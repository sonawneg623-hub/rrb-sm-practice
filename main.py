import hashlib
import hmac
import json
import os
import random
from datetime import datetime, timezone
from collections import defaultdict

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import ai
import db
from pdf_parser import extract_text, parse_pdf
from syllabus import PATTERN, SYLLABUS, guess_topic, topic_from_title

app = FastAPI(title="RRB Station Master Practice")

try:
    from postgrest.exceptions import APIError

    @app.exception_handler(APIError)
    async def db_error(request: Request, exc: APIError):
        info = exc.args[0] if exc.args and isinstance(exc.args[0], dict) else {}
        msg = info.get("message") or str(exc)
        hint = info.get("hint") or ""
        if "column" in msg:
            hint = ("Your database needs an upgrade. In Supabase > SQL Editor run: "
                    "alter table questions add column if not exists topic text; "
                    "alter table questions add column if not exists image text; "
                    "alter table attempts add column if not exists ai jsonb;")
        return JSONResponse(status_code=500, content={"detail": f"Database error: {msg}. {hint}".strip()})
except ImportError:  # pragma: no cover
    pass

PIN = os.getenv("APP_PIN", "")
SECRET = os.getenv("SECRET_KEY", "change-me")
MAX_PDF_MB = 25


# ---------- auth (single-user PIN) ----------
def _token() -> str:
    return hmac.new(SECRET.encode(), b"rrb-ok", hashlib.sha256).hexdigest()


def _authed(request: Request) -> bool:
    return (not PIN) or hmac.compare_digest(request.cookies.get("auth", ""), _token())


def require_auth(request: Request):
    if not _authed(request):
        raise HTTPException(401, "Enter your PIN to continue")


class LoginIn(BaseModel):
    pin: str


@app.get("/api/me")
def me(request: Request):
    return {"auth_required": bool(PIN), "authed": _authed(request), "ai": ai.enabled()}


@app.post("/api/login")
def login(body: LoginIn, request: Request, response: Response):
    if PIN and not hmac.compare_digest(body.pin, PIN):
        raise HTTPException(401, "Wrong PIN")
    response.set_cookie(
        "auth", _token(), httponly=True, samesite="lax",
        secure=request.url.scheme == "https", max_age=60 * 60 * 24 * 90,
    )
    return {"ok": True}


# ---------- upload / parse / save ----------
@app.get("/api/syllabus", dependencies=[Depends(require_auth)])
def syllabus():
    return [{"subject": s, "topics": list(t), "pattern": PATTERN.get(s, 0)} for s, t in SYLLABUS.items()]


@app.post("/api/parse", dependencies=[Depends(require_auth)])
def parse(file: UploadFile = File(...), subject: str = Form(""), topic: str = Form(""),
          title: str = Form(""), want_chunks: bool = Form(False)):
    data = file.file.read()
    if len(data) > MAX_PDF_MB * 1024 * 1024:
        raise HTTPException(413, f"PDF is larger than {MAX_PDF_MB} MB")
    if not data.startswith(b"%PDF"):
        raise HTTPException(400, "That file is not a PDF")
    questions, message, raw = parse_pdf(data)
    # topic: the one you picked > a topic named in the title / file name > a keyword guess per question
    hint = None if topic else topic_from_title(subject, f"{title} {file.filename or ''}")
    by_kw = 0
    for q in questions:
        if topic or hint:
            q["topic"] = topic or hint
        else:
            q["topic"] = guess_topic(subject, q["text"] + " " + " ".join(q["options"]))
            by_kw += q["topic"] is not None
    note = ""
    if hint:
        note = f' Topic "{hint}" was taken from the file name.'
    elif not topic and questions:
        note = f" Topics guessed from the question text: {by_kw} of {len(questions)} (the rest are Untagged)."
    out = {"questions": questions, "message": (message or "") + note, "raw": raw}
    if want_chunks:
        text, _ = extract_text(data)
        out["chunks"] = ai.chunk_text(text)
    return out


class ChunkIn(BaseModel):
    text: str = Field(max_length=20000)
    subject: str = ""
    topic: str = ""


@app.post("/api/ai/extract", dependencies=[Depends(require_auth)])
def ai_extract(body: ChunkIn):
    if not ai.enabled():
        raise HTTPException(400, "AI is not set up. Add GROQ_API_KEY on the server.")
    try:
        qs = ai.extract_questions(body.text)
    except RuntimeError as e:
        raise HTTPException(502, str(e))
    for q in qs:
        q["topic"] = body.topic or guess_topic(body.subject, q["text"] + " " + " ".join(q["options"]))
    return {"questions": qs}


class SolveItem(BaseModel):
    text: str = Field(max_length=3000)
    options: list[str] = Field(min_length=4, max_length=4)


class SolveIn(BaseModel):
    questions: list[SolveItem] = Field(max_length=8)


@app.post("/api/ai/solve", dependencies=[Depends(require_auth)])
def ai_solve(body: SolveIn):
    """Suggest answers for questions that have none. These are guesses: the app labels them for checking."""
    if not ai.enabled():
        raise HTTPException(400, "AI is not set up. Add GROQ_API_KEY on the server.")
    try:
        return {"answers": ai.solve_questions([q.model_dump() for q in body.questions])}
    except RuntimeError as e:
        raise HTTPException(502, str(e))


class TopicsIn(BaseModel):
    subject: str
    texts: list[str] = Field(max_length=25)


@app.post("/api/ai/topics", dependencies=[Depends(require_auth)])
def ai_topics(body: TopicsIn):
    if not ai.enabled():
        raise HTTPException(400, "AI is not set up. Add GROQ_API_KEY on the server.")
    topics = list(SYLLABUS.get(body.subject, {}))
    if not topics:
        raise HTTPException(400, "Unknown subject")
    try:
        return {"topics": ai.classify_topics(body.subject, topics, body.texts)}
    except RuntimeError as e:
        raise HTTPException(502, str(e))


class QIn(BaseModel):
    qno: int | None = None
    subject: str
    topic: str | None = None
    text: str
    options: list[str]
    answer: int | None = Field(None, ge=0, le=3)
    explanation: str | None = None
    image: str | None = Field(None, max_length=1_500_000)   # data: URL of a cropped graph / table


class PaperIn(BaseModel):
    title: str
    questions: list[QIn]


@app.post("/api/papers", dependencies=[Depends(require_auth)])
def save_paper(body: PaperIn):
    qs = [q for q in body.questions if q.text.strip() and len(q.options) == 4]
    if not qs:
        raise HTTPException(400, "No valid questions to save")
    paper = db.sb().table("papers").insert(
        {"title": body.title.strip() or "Untitled", "n_questions": len(qs)}
    ).execute().data[0]
    rows = [{**q.model_dump(), "paper_id": paper["id"]} for q in qs]
    for r in rows:
        if r.get("image") and not r["image"].startswith("data:image/"):
            r["image"] = None
    for i in range(0, len(rows), 40):                      # small batches: figures make rows large
        db.sb().table("questions").insert(rows[i : i + 40]).execute()
    return {"id": paper["id"], "saved": len(qs)}


@app.get("/api/papers", dependencies=[Depends(require_auth)])
def list_papers():
    return db.sb().table("papers").select("*").order("created_at", desc=True).execute().data


@app.get("/api/library", dependencies=[Depends(require_auth)])
def library():
    """Question counts per (subject, topic, PDF) for the Library drill-down."""
    papers = db.sb().table("papers").select("*").order("created_at", desc=True).execute().data
    agg = defaultdict(lambda: [0, 0])
    for q in db.all_rows("questions", "id,paper_id,subject,topic,answer"):
        a = agg[(q["subject"], q["topic"] or "", q["paper_id"])]
        a[0] += 1
        a[1] += q["answer"] is not None
    rows = [{"subject": s, "topic": t, "paper_id": p, "count": c, "answered": a} for (s, t, p), (c, a) in agg.items()]
    return {"papers": papers, "rows": rows}


@app.delete("/api/papers/{paper_id}", dependencies=[Depends(require_auth)])
def delete_paper(paper_id: str):
    db.sb().table("papers").delete().eq("id", paper_id).execute()
    return {"ok": True}


# ---------- exam ----------
def _eligible(paper_ids: list[str]):
    def apply(q):
        q = q.not_.is_("answer", "null")
        return q.in_("paper_id", paper_ids) if paper_ids else q
    return db.all_rows("questions", "id,subject,topic", apply)


@app.get("/api/subjects", dependencies=[Depends(require_auth)])
def subjects(paper_ids: str = ""):
    ids = [p for p in paper_ids.split(",") if p]
    subs, tops = defaultdict(int), defaultdict(int)
    for r in _eligible(ids):
        subs[r["subject"]] += 1
        tops[(r["subject"], r["topic"] or "")] += 1
    return {
        "subjects": [{"subject": s, "count": c} for s, c in sorted(subs.items())],
        "topics": [{"subject": s, "topic": t, "count": c} for (s, t), c in sorted(tops.items())],
    }


class TopicPick(BaseModel):
    subject: str
    topic: str = ""   # "" = questions with no topic tag
    n: int


class StartIn(BaseModel):
    picks: dict[str, int] = {}              # subject -> count
    topic_picks: list[TopicPick] = []       # or: (subject, topic) -> count
    mix_all: int = 0                        # miscellaneous: n random questions from every subject and topic
    paper_ids: list[str] = []
    shuffle: bool = True


@app.post("/api/exam/start", dependencies=[Depends(require_auth)])
def start_exam(body: StartIn):
    rows = _eligible(body.paper_ids)
    chosen = []
    if body.mix_all:
        ids = [r["id"] for r in rows]
        chosen = random.sample(ids, min(max(body.mix_all, 0), len(ids)))
    elif body.topic_picks:
        pool = defaultdict(list)
        for r in rows:
            pool[(r["subject"], r["topic"] or "")].append(r["id"])
        for p in body.topic_picks:
            ids = pool.get((p.subject, p.topic), [])
            n = min(max(p.n, 0), len(ids))
            chosen += random.sample(ids, n) if body.shuffle else sorted(ids)[:n]
    else:
        pool = defaultdict(list)
        for r in rows:
            pool[r["subject"]].append(r["id"])
        for subject, n in body.picks.items():
            ids = pool.get(subject, [])
            n = min(max(n, 0), len(ids))
            chosen += random.sample(ids, n) if body.shuffle else sorted(ids)[:n]
    if not chosen:
        raise HTTPException(400, "Pick at least one question")
    got = {r["id"]: r for r in db.by_ids("questions", "id,subject,topic,qno,text,options,image", chosen)}
    return {"questions": [got[i] for i in chosen if i in got]}


class SubmitIn(BaseModel):
    question_ids: list[str]
    answers: dict[str, int] = {}
    time_taken: int = 0
    title: str = "Practice test"
    marks_per_q: float = 1
    negative: float = Field(0, ge=0)
    duration_min: int = 0
    times: dict[str, float] | None = None   # seconds spent on each question


@app.post("/api/exam/submit", dependencies=[Depends(require_auth)])
def submit_exam(body: SubmitIn):
    qs = {q["id"]: q for q in db.by_ids("questions", "id,subject,topic,answer", body.question_ids)}
    per = defaultdict(lambda: {"total": 0, "correct": 0, "wrong": 0, "skipped": 0, "score": 0.0})
    review, correct, wrong, skipped = [], 0, 0, 0
    for qid in body.question_ids:
        q = qs.get(qid)
        if not q:
            continue
        chosen = body.answers.get(qid)
        s = per[q["subject"]]
        s["total"] += 1
        if chosen is None:
            skipped += 1
            s["skipped"] += 1
        elif chosen == q["answer"]:
            correct += 1
            s["correct"] += 1
            s["score"] += body.marks_per_q
        else:
            wrong += 1
            s["wrong"] += 1
            s["score"] -= body.negative
        t = None if body.times is None else round(min(max(body.times.get(qid, 0), 0), 3600), 1)
        review.append({"id": qid, "chosen": chosen, "correct": q["answer"], "subject": q["subject"],
                       "topic": q.get("topic") or "", "time": t})
    total = correct + wrong + skipped
    score = round(correct * body.marks_per_q - wrong * body.negative, 2)
    for s in per.values():
        s["score"] = round(s["score"], 2)
    row = {
        "title": body.title,
        "config": {
            "marks_per_q": body.marks_per_q, "negative": body.negative,
            "duration_min": body.duration_min,
        },
        "score": score, "max_score": round(total * body.marks_per_q, 2),
        "correct": correct, "wrong": wrong, "skipped": skipped, "total": total,
        "time_taken": body.time_taken, "per_subject": per, "review": review,
    }
    saved = db.sb().table("attempts").insert(row).execute().data[0]
    return {"id": saved["id"]}


@app.get("/api/attempts", dependencies=[Depends(require_auth)])
def attempts():
    cols = "id,created_at,title,score,max_score,correct,wrong,skipped,total,time_taken,per_subject"
    return db.sb().table("attempts").select(cols).order("created_at", desc=True).limit(300).execute().data


@app.get("/api/attempts/{attempt_id}", dependencies=[Depends(require_auth)])
def attempt(attempt_id: str):
    res = db.sb().table("attempts").select("*").eq("id", attempt_id).execute().data
    if not res:
        raise HTTPException(404, "Attempt not found")
    a = res[0]
    qs = {q["id"]: q for q in db.by_ids("questions", "id,subject,topic,qno,text,options,answer,explanation,image",
                                         [r["id"] for r in a["review"]])}
    a["questions"] = [
        {**qs[r["id"]], "chosen": r["chosen"], "time": r.get("time")} for r in a["review"] if r["id"] in qs
    ]
    return a


# ---------- optional AI coaching for one finished test (only when the person asks) ----------
def _load_attempt(aid: str):
    res = db.sb().table("attempts").select("*").eq("id", aid).execute().data
    if not res:
        raise HTTPException(404, "Attempt not found")
    return res[0]


def _need_ai():
    if not ai.enabled():
        raise HTTPException(400, "AI is not set up. Add GROQ_API_KEY on the server.")


@app.post("/api/attempts/{aid}/ai/analysis", dependencies=[Depends(require_auth)])
def attempt_ai_analysis(aid: str):
    _need_ai()
    a = _load_attempt(aid)
    review = a["review"]
    qs = {q["id"]: q for q in db.by_ids("questions", "id,subject,topic,text", [r["id"] for r in review])}
    cfg = a.get("config") or {}
    target = round((cfg.get("duration_min") or 0) * 60 / max(a.get("total") or 1, 1)) or DEFAULT_TARGET
    topics = defaultdict(lambda: {"right": 0, "wrong": 0, "skipped": 0, "t": 0.0, "tn": 0})
    flagged, timed, unreached = [], [], 0
    for r in review:
        q = qs.get(r["id"]) or {}
        key = r.get("topic") or q.get("topic") or r.get("subject") or q.get("subject") or "Other"
        t, chosen = r.get("time"), r.get("chosen")
        b = topics[key]
        if chosen is None:
            b["skipped"] += 1; status = "skipped"
            if t is not None and t <= 0:
                unreached += 1
        elif chosen == r.get("correct"):
            b["right"] += 1; status = "right"
        else:
            b["wrong"] += 1; status = "wrong"
        if t:
            b["t"] += t; b["tn"] += 1
            timed.append({"topic": key, "status": status, "seconds": round(t)})
        if status != "right" and q.get("text"):
            flagged.append({"topic": key, "status": status, "seconds": round(t) if t else None, "question": q["text"][:140]})
    has_time = any(r.get("time") is not None for r in review)
    rows = []
    for k, b in topics.items():
        avg = round(b["t"] / b["tn"]) if b["tn"] else None
        rows.append({"topic": k, "right": b["right"], "wrong": b["wrong"], "skipped": b["skipped"],
                     "avg_seconds": avg, "slow_for_exam": bool(avg and avg > target * 1.4)})
    rows.sort(key=lambda x: -(x["wrong"] + x["skipped"]))
    att = a["correct"] + a["wrong"]
    facts = {
        "test": a["title"], "score": f"{a['score']} out of {a['max_score']}", "correct": a["correct"], "wrong": a["wrong"],
        "skipped": a["skipped"], "accuracy_when_attempted_percent": round(100 * a["correct"] / att) if att else None,
        "time_used_minutes": round(a["time_taken"] / 60, 1), "time_allowed_minutes": cfg.get("duration_min"),
        "seconds_per_question_available": target, "time_per_question_recorded": has_time,
        "questions_never_opened": unreached if has_time else None,
        "negative_marks_per_wrong_answer": cfg.get("negative"),
        "topics": rows, "slowest_questions": sorted(timed, key=lambda x: -x["seconds"])[:5], "questions_to_review": flagged[:20],
    }
    try:
        result = ai.analyse_test("FACTS:\n" + json.dumps(facts, ensure_ascii=False))
    except RuntimeError as e:
        raise HTTPException(502, str(e))
    result["created_at"] = datetime.now(timezone.utc).isoformat()
    saved = {**(a.get("ai") or {}), "analysis": result}
    db.sb().table("attempts").update({"ai": saved}).eq("id", aid).execute()
    return result


class ExplainIn(BaseModel):
    question_ids: list[str] = Field(max_length=6)


@app.post("/api/attempts/{aid}/ai/explain", dependencies=[Depends(require_auth)])
def attempt_ai_explain(aid: str, body: ExplainIn):
    _need_ai()
    a = _load_attempt(aid)
    by_id = {r["id"]: r for r in a["review"]}
    ids = [i for i in body.question_ids if i in by_id]
    qs = {q["id"]: q for q in db.by_ids("questions", "id,text,options,answer,explanation,image", ids)}
    items, order = [], []
    for i in ids:
        q, r = qs.get(i), by_id[i]
        if not q or q.get("image") or q.get("answer") is None or r["chosen"] == q["answer"]:
            continue                      # right answers and graph questions (the AI cannot see graphs) are skipped
        items.append({"text": q["text"], "options": q["options"], "correct": q["answer"], "chosen": r["chosen"],
                      "solution": q.get("explanation")})
        order.append(i)
    got = {}
    if items:
        try:
            texts = ai.explain_mistakes(items)
        except RuntimeError as e:
            raise HTTPException(502, str(e))
        got = {qid: t for qid, t in zip(order, texts) if t}
    if got:
        ai_obj = a.get("ai") or {}
        ai_obj["explanations"] = {**(ai_obj.get("explanations") or {}), **got}
        db.sb().table("attempts").update({"ai": ai_obj}).eq("id", aid).execute()
    return {"explanations": got}


# ---------- analysis: weak areas and time management ----------
MIN_N = 5          # need at least this many answered/seen questions before judging a topic
DEFAULT_TARGET = 72  # seconds per question in the real CBT (120 min / 100 questions)


def _bucket():
    return {"n": 0, "correct": 0, "wrong": 0, "skipped": 0, "unreached": 0, "t": 0.0, "tn": 0, "target": 0.0}


def _finish(b):
    att = b["correct"] + b["wrong"]
    return {
        "n": b["n"], "correct": b["correct"], "wrong": b["wrong"], "skipped": b["skipped"], "unreached": b["unreached"],
        "mastery": round(100 * b["correct"] / b["n"], 1) if b["n"] else 0,
        "accuracy": round(100 * b["correct"] / att, 1) if att else None,
        "skip_rate": round(100 * b["skipped"] / b["n"], 1) if b["n"] else 0,
        "avg_time": round(b["t"] / b["tn"], 1) if b["tn"] else None,
        "target_time": round(b["target"] / b["tn"], 1) if b["tn"] else None,
        "pace": round(b["t"] / b["target"], 2) if b["target"] else None,   # >1 = slower than the exam allows
    }


def _reasons(x):
    r = []
    att = x["correct"] + x["wrong"]
    if x["accuracy"] is not None and att >= 3 and x["accuracy"] < 50:
        r.append(f"Low accuracy: {x['accuracy']}% ({x['correct']} of {att} attempted)")
    if x["skip_rate"] >= 25:
        r.append(f"Skipped {x['skip_rate']}% of these questions - revise the concept or build speed")
    if x["pace"] and x["pace"] > 1.4:
        r.append(f"Slow: {x['avg_time']}s per question, about {x['target_time']}s is available")
    if x["pace"] and x["pace"] < 0.55 and x["accuracy"] is not None and x["accuracy"] < 60:
        r.append(f"Rushing: {x['avg_time']}s per question but only {x['accuracy']}% correct - read each question carefully")
    if x["n"] and x["wrong"] / x["n"] >= 0.35:
        r.append(f"{x['wrong']} wrong answers cost negative marks - skip when you are unsure")
    return r


@app.get("/api/analytics", dependencies=[Depends(require_auth)])
def analytics():
    atts = (db.sb().table("attempts").select("id,created_at,config,total,review")
            .order("created_at", desc=True).limit(200).execute().data)
    bank = db.all_rows("questions", "id,subject,topic,answer")
    tag = {q["id"]: (q["subject"], q["topic"] or "") for q in bank}
    avail = defaultdict(int)
    for q in bank:
        if q["answer"] is not None:
            avail[(q["subject"], q["topic"] or "")] += 1
    topics, subjects, overall = defaultdict(_bucket), defaultdict(_bucket), _bucket()
    for a in atts:
        total = max(a.get("total") or len(a["review"]) or 1, 1)
        target = ((a.get("config") or {}).get("duration_min") or 0) * 60 / total or DEFAULT_TARGET
        for r in a["review"]:
            subj, top = r.get("subject"), r.get("topic")
            if subj is None:                      # older attempts: use the question's current tags
                st = tag.get(r["id"])
                if not st:
                    continue
                subj, top = st
            t = r.get("time")
            for b in (topics[(subj, top or "")], subjects[subj], overall):
                b["n"] += 1
                if r.get("chosen") is None:
                    b["skipped"] += 1
                    if t is not None and t <= 0:
                        b["unreached"] += 1       # never opened: usually means time ran out
                elif r["chosen"] == r.get("correct"):
                    b["correct"] += 1
                else:
                    b["wrong"] += 1
                if t is not None and t > 0:
                    b["t"] += t; b["tn"] += 1; b["target"] += target
    ov = _finish(overall)
    tops = []
    for (sub, top), b in topics.items():
        x = _finish(b)
        x.update(subject=sub, topic=top, available=avail.get((sub, top), 0), enough=b["n"] >= MIN_N)
        x["reasons"] = _reasons(x) if x["enough"] else []
        x["priority"] = round((100 - x["mastery"]) + (10 if x["pace"] and x["pace"] > 1.4 else 0)
                              + (5 if x["skip_rate"] >= 25 else 0), 1) if x["enough"] else None
        tops.append(x)
    tops.sort(key=lambda x: (x["priority"] is None, -(x["priority"] or 0), -x["n"]))
    focus = [i for i, x in enumerate(tops) if x["enough"] and (x["mastery"] < 70 or x["reasons"])][:3]
    subs = []
    for sub, b in subjects.items():
        x = _finish(b); x["subject"] = sub; subs.append(x)
    subs.sort(key=lambda x: x["mastery"])
    tips = []
    if ov["pace"] and ov["pace"] > 1.15:
        tips.append(f"You take {ov['avg_time']}s per question on average but the exam allows about {ov['target_time']}s. "
                    f"Move on after ~{int(ov['target_time'] * 1.3)}s and come back if time is left.")
    if ov["n"] and ov["unreached"] / ov["n"] > 0.05:
        tips.append(f"{round(100 * ov['unreached'] / ov['n'])}% of questions were never opened, which suggests time ran out. "
                    "Do your strongest sections first and skim the paper before spending long on one question.")
    timed = [x for x in subs if x["avg_time"]]
    if timed:
        slow = max(timed, key=lambda x: x["pace"] or 0)
        if slow["pace"] and slow["pace"] > 1.1:
            tips.append(f"{slow['subject']} is your slowest subject ({slow['avg_time']}s per question, target {slow['target_time']}s).")
    if ov["n"] and ov["wrong"] / ov["n"] >= 0.3:
        tips.append("Many wrong answers: with 1/3 negative marking, guessing between 4 options is a losing bet unless you can eliminate two.")
    return {"tests": len(atts), "min_n": MIN_N, "overall": ov, "subjects": subs, "topics": tops, "focus": focus,
            "tips": tips, "has_time": ov["avg_time"] is not None}


# ---------- PWA shell ----------
@app.get("/")
def index():
    return FileResponse("static/index.html", headers={"Cache-Control": "no-cache"})


@app.get("/sw.js")
def sw():
    return FileResponse("static/sw.js", media_type="application/javascript",
                        headers={"Cache-Control": "no-cache"})


@app.get("/manifest.json")
def manifest():
    return FileResponse("static/manifest.json", media_type="application/manifest+json")


app.mount("/static", StaticFiles(directory="static"), name="static")


@app.get("/{full_path:path}", include_in_schema=False)
def spa(full_path: str):
    """Deep links such as /library/basic-science-and-maths/percentages load the same app shell."""
    if full_path.startswith(("api/", "static/")) or "." in full_path.rsplit("/", 1)[-1]:
        raise HTTPException(404)
    return FileResponse("static/index.html", headers={"Cache-Control": "no-cache"})
