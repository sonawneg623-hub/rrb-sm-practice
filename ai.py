"""Optional Groq (free tier) helpers. Everything here is skipped unless GROQ_API_KEY is set.

Used for two things only:
  1. extract_questions(): re-read messy PDF text that the regex parser could not handle
  2. classify_topics():   tag questions with a syllabus topic
The AI never invents answers - it only copies an answer when the text states one.
"""
import json
import os
import re
import time

import httpx

URL = "https://api.groq.com/openai/v1/chat/completions"
_Q_START = re.compile(r"^\s*(?:Q(?:uestion)?\.?\s*)?\d{1,3}\s*[.)]\s")


def enabled() -> bool:
    return bool(os.getenv("GROQ_API_KEY"))


_model_override = None
_PREFER = ("llama-3.3-70b", "llama-3.1-70b", "gpt-oss-120b", "gpt-oss-20b", "llama-3.1-8b", "llama")
_SKIP = ("whisper", "guard", "tts", "vision-preview", "prompt-guard", "distil")


def _pick_model(key: str, avoid: str):
    """Ask Groq which models exist right now and choose a chat model (used if the default was retired)."""
    r = httpx.get("https://api.groq.com/openai/v1/models", headers={"Authorization": f"Bearer {key}"}, timeout=20)
    if r.status_code >= 400:
        return None
    ids = [m["id"] for m in r.json().get("data", []) if m.get("active", True)]
    for pref in _PREFER:
        for i in ids:
            if pref in i and i != avoid and not any(x in i for x in _SKIP):
                return i
    return None


def _json_from(content: str) -> dict:
    content = re.sub(r"^```(?:json)?|```$", "", content.strip(), flags=re.M).strip()
    try:
        return json.loads(content)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", content, re.S)
        if m:
            try:
                return json.loads(m.group(0))
            except json.JSONDecodeError:
                pass
    raise RuntimeError("Groq returned an answer the app could not read - try again")


def _chat(system: str, user: str, max_tokens: int = 3500) -> dict:
    global _model_override
    key = os.getenv("GROQ_API_KEY")
    if not key:
        raise RuntimeError("GROQ_API_KEY is not set on the server")
    model = _model_override or os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    json_mode, waited, switched = True, 0.0, False
    for _ in range(7):
        body = {"model": model, "temperature": 0, "max_tokens": max_tokens,
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        try:
            r = httpx.post(URL, headers={"Authorization": f"Bearer {key}"}, json=body, timeout=60)
        except httpx.HTTPError as e:
            raise RuntimeError(f"Could not reach Groq: {e}")
        if r.status_code == 429:  # free-tier rate limit: wait and retry
            wait = min(float(r.headers.get("retry-after", 6)), 20)
            waited += wait
            if waited > 45:
                break
            time.sleep(wait)
            continue
        if r.status_code in (401, 403):
            raise RuntimeError("Groq rejected the API key - check GROQ_API_KEY")
        if r.status_code >= 400:
            text = r.text.lower()
            if json_mode and ("response_format" in text or "json" in text):
                json_mode = False  # this model does not support JSON mode: ask in plain text
                continue
            if not switched and ("model" in text or r.status_code == 404):
                alt = _pick_model(key, model)  # default model retired? choose one that exists
                if alt:
                    model, _model_override, switched = alt, alt, True
                    continue
            raise RuntimeError(f"Groq error {r.status_code}: {r.text[:300]}")
        return _json_from(r.json()["choices"][0]["message"]["content"])
    raise RuntimeError("Groq free tier is rate-limiting you. Wait a minute and try again.")


def chunk_text(text: str, size: int = 4500):
    """Split text into ~size-char pieces, preferring to cut just before a numbered question."""
    chunks, cur, n = [], [], 0
    for line in text.splitlines():
        if n >= size and (_Q_START.match(line) or n >= size * 1.4):
            chunks.append("\n".join(cur)); cur, n = [], 0
        cur.append(line); n += len(line) + 1
    if "".join(cur).strip():
        chunks.append("\n".join(cur))
    return chunks


EXTRACT_SYS = (
    "You extract multiple-choice questions from text copied out of an exam PDF. "
    'Reply with JSON only: {"questions":[{"qno":number|null,"text":string,"options":[4 strings],'
    '"answer":"A"|"B"|"C"|"D"|null,"explanation":string|null}]}. Rules: '
    "keep every number, unit and symbol exactly; write powers with unicode superscripts (10⁶, 4²) and "
    "subscripts (H₂O); options must NOT include their A/B/C/D labels; ignore page headers, footers, "
    "instructions, answer sheets and score calculators; set answer ONLY if the text itself states or marks "
    "it (answer line, answer key, tick) - never solve the question yourself, use null otherwise; "
    "skip any question that does not have exactly 4 options."
)


def extract_questions(text: str):
    data = _chat(EXTRACT_SYS, "TEXT:\n" + text)
    out = []
    for q in data.get("questions", []):
        opts = q.get("options")
        if not isinstance(opts, list) or len(opts) != 4 or not str(q.get("text", "")).strip():
            continue
        ans = str(q.get("answer") or "").strip().upper()[:1]
        answer = "ABCD".find(ans) if ans in list("ABCD") else None
        out.append({
            "qno": q.get("qno") if isinstance(q.get("qno"), int) else None,
            "text": str(q["text"]).strip(), "options": [str(o).strip() for o in opts],
            "answer": answer, "answer_src": "ai" if answer is not None else None,
            "explanation": (q.get("explanation") or None),
            "issues": [] if answer is not None else ["No answer found - tap the correct option"],
        })
    return out


def classify_topics(subject: str, topics: list[str], texts: list[str]):
    """Return one topic (or None) per text."""
    listing = "\n".join(f"{i}: {t[:400]}" for i, t in enumerate(texts))
    system = (
        f'You label exam questions. Subject: "{subject}". Allowed topics: {json.dumps(topics)}. '
        'Reply with JSON only: {"topics":[{"i":number,"topic":string}]} - one entry per question, '
        "topic must be exactly one of the allowed topics."
    )
    data = _chat(system, listing, max_tokens=1500)
    result = [None] * len(texts)
    for item in data.get("topics", []):
        i, t = item.get("i"), item.get("topic")
        if isinstance(i, int) and 0 <= i < len(texts) and t in topics:
            result[i] = t
    return result


SOLVE_SYS = (
    "You are a careful tutor solving multiple-choice questions for an Indian railway recruitment exam. "
    'Reply with JSON only: {"answers":[{"i":number,"work":string,"answer":"A"|"B"|"C"|"D"|null}]}. '
    '"work" is the short calculation or reasoning (at most 40 words) and must come before "answer". '
    "Give null if the question needs a graph, table or figure that is not in the text, or if it is ambiguous. "
    "Double-check arithmetic and units before answering."
)


def solve_questions(items: list[dict]):
    """items: [{text, options[4]}]. Returns [{answer: 0-3 | None, work: str}] - these are GUESSES to be verified."""
    listing = "\n\n".join(
        f"{i}: {q['text']}\n" + "\n".join(f"{'ABCD'[k]}) {o}" for k, o in enumerate(q["options"]))
        for i, q in enumerate(items)
    )
    data = _chat(SOLVE_SYS, listing, max_tokens=3500)
    out = [{"answer": None, "work": ""} for _ in items]
    for a in data.get("answers", []):
        i = a.get("i")
        if isinstance(i, int) and 0 <= i < len(items):
            letter = str(a.get("answer") or "").strip().upper()[:1]
            out[i] = {"answer": "ABCD".find(letter) if letter in list("ABCD") else None,
                      "work": str(a.get("work") or "").strip()}
    return out


# ---------------------------------------------------------------- per-test coaching (always on request)
ANALYSE_SYS = (
    "You are a supportive exam coach for the RRB Station Master CBT (100 questions in 120 minutes, about 72 seconds "
    "per question, 1/3 negative marking). You are given FACTS about ONE practice test. Use only those facts - "
    "never invent numbers, topics or questions. Be specific, kind and practical. "
    'Reply with JSON only: {"summary": string (2-3 sentences), "time_management": [string] (3-5 observations or tips '
    'that cite the real numbers; if time was not recorded say so), "strong": [{"topic": string, "evidence": string}], '
    '"weak": [{"topic": string, "evidence": string, "fix": string}], "plan": [string] (3-5 concrete next steps)}. '
    "Strong and weak topics must be topics that appear in the facts."
)


def _strs(x, n):
    return [str(i).strip() for i in (x if isinstance(x, list) else []) if str(i).strip()][:n]


def _items(x, keys, n):
    out = []
    for it in (x if isinstance(x, list) else [])[:n]:
        if isinstance(it, dict) and str(it.get(keys[0], "")).strip():
            out.append({k: str(it.get(k, "")).strip() for k in keys})
    return out


def analyse_test(facts: str) -> dict:
    d = _chat(ANALYSE_SYS, facts, max_tokens=1800)
    return {
        "summary": str(d.get("summary", "")).strip(),
        "time_management": _strs(d.get("time_management"), 6),
        "strong": _items(d.get("strong"), ("topic", "evidence"), 6),
        "weak": _items(d.get("weak"), ("topic", "evidence", "fix"), 6),
        "plan": _strs(d.get("plan"), 6),
    }


EXPLAIN_SYS = (
    "You explain mistakes on multiple-choice questions for an Indian railway recruitment exam. For each question you "
    "get the correct option, the option the student chose (or none), and sometimes the official solution. "
    "Explain in at most 60 words why the correct option is right, with the key step or calculation; if the student "
    "chose a wrong option, say in one short sentence the likely mistake. Treat the given correct option as the key - "
    "but if it clearly looks wrong to you, begin with 'Check the answer key:' and say why. "
    'Reply with JSON only: {"explanations":[{"i":number,"text":string}]}.'
)


def explain_mistakes(items: list[dict]):
    """items: [{text, options[4], correct:int, chosen:int|None, solution:str|None}] -> [str|None]."""
    parts = []
    for i, q in enumerate(items):
        opts = "\n".join(f"{'ABCD'[k]}) {o}" for k, o in enumerate(q["options"]))
        chosen = "ABCD"[q["chosen"]] if q["chosen"] is not None else "none (skipped)"
        sol = f"\nOfficial solution: {q['solution']}" if q.get("solution") else ""
        parts.append(f"{i}: {q['text']}\n{opts}\nCorrect: {'ABCD'[q['correct']]}\nStudent chose: {chosen}{sol}")
    d = _chat(EXPLAIN_SYS, "\n\n".join(parts), max_tokens=2500)
    out = [None] * len(items)
    for e in d.get("explanations", []):
        i = e.get("i")
        if isinstance(i, int) and 0 <= i < len(items) and str(e.get("text", "")).strip():
            out[i] = str(e["text"]).strip()
    return out
