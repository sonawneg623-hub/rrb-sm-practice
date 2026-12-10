import hashlib
import hmac
import os
import random
from collections import defaultdict

from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import ai
import db
from pdf_parser import extract_text, parse_pdf
from syllabus import PATTERN, SYLLABUS, guess_topic

app = FastAPI(title="RRB Station Master Practice")

try:
    from postgrest.exceptions import APIError

    @app.exception_handler(APIError)
    async def db_error(request: Request, exc: APIError):
        info = exc.args[0] if exc.args and isinstance(exc.args[0], dict) else {}
        msg = info.get("message") or str(exc)
        hint = info.get("hint") or ""
        if "topic" in msg and "column" in msg:
            hint = ("Your database needs the topic upgrade. In Supabase > SQL Editor run: "
                    "alter table questions add column if not exists topic text;")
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
          want_chunks: bool = Form(False)):
    data = file.file.read()
    if len(data) > MAX_PDF_MB * 1024 * 1024:
        raise HTTPException(413, f"PDF is larger than {MAX_PDF_MB} MB")
    if not data.startswith(b"%PDF"):
        raise HTTPException(400, "That file is not a PDF")
    questions, message, raw = parse_pdf(data)
    for q in questions:  # topic: the one you picked, else a keyword guess
        q["topic"] = topic or guess_topic(subject, q["text"] + " " + " ".join(q["options"]))
    out = {"questions": questions, "message": message, "raw": raw}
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
    for i in range(0, len(rows), 200):
        db.sb().table("questions").insert(rows[i : i + 200]).execute()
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
    paper_ids: list[str] = []
    shuffle: bool = True


@app.post("/api/exam/start", dependencies=[Depends(require_auth)])
def start_exam(body: StartIn):
    rows = _eligible(body.paper_ids)
    chosen = []
    if body.topic_picks:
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
    got = {r["id"]: r for r in db.by_ids("questions", "id,subject,topic,qno,text,options", chosen)}
    return {"questions": [got[i] for i in chosen if i in got]}


class SubmitIn(BaseModel):
    question_ids: list[str]
    answers: dict[str, int] = {}
    time_taken: int = 0
    title: str = "Practice test"
    marks_per_q: float = 1
    negative: float = Field(0, ge=0)
    duration_min: int = 0


@app.post("/api/exam/submit", dependencies=[Depends(require_auth)])
def submit_exam(body: SubmitIn):
    qs = {q["id"]: q for q in db.by_ids("questions", "id,subject,answer", body.question_ids)}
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
        review.append({"id": qid, "chosen": chosen, "correct": q["answer"]})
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
    qs = {q["id"]: q for q in db.by_ids("questions", "id,subject,topic,qno,text,options,answer,explanation",
                                         [r["id"] for r in a["review"]])}
    a["questions"] = [
        {**qs[r["id"]], "chosen": r["chosen"]} for r in a["review"] if r["id"] in qs
    ]
    return a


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
