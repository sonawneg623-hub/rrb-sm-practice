"""Extract MCQs from a text-based PDF.

Handles the layouts common in Indian exam PDFs:
  * options  A. / A) / (A) / (a)   or   (1) (2) (3) (4) / 1) 2) 3) 4)
  * answers  "Ans: B", "Ans. (b)", "Correct Answer: C", "Answer - 2", "Ans (d)" under each question
  * answers  in an "Answer Key" section at the end (with or without a heading)
  * answers  shown by a bold / coloured option, or a tick mark next to it
Scanned (image-only) PDFs need OCR first.
"""
import re

import pymupdf

TICKS = "✓✔☑√"


# ---------------------------------------------------------------- extraction
def _is_highlight(span) -> bool:
    font = (span.get("font") or "").lower()
    bold = bool(span.get("flags", 0) & 16) or "bold" in font or "black" in font
    c = span.get("color", 0)
    r, g, b = (c >> 16) & 255, (c >> 8) & 255, c & 255
    coloured = (max(r, g, b) - min(r, g, b)) > 60 and max(r, g, b) < 245  # saturated, not grey
    return bold or coloured


def extract_text(data: bytes):
    """Return (text, hl) where hl[i] == '1' if text[i] was bold/coloured."""
    doc = pymupdf.open(stream=data, filetype="pdf")
    t, h = [], []
    try:
        for page in doc:
            for block in page.get_text("dict")["blocks"]:
                if block.get("type") != 0:
                    continue
                for line in block["lines"]:
                    for sp in line["spans"]:
                        s = sp["text"]
                        flag = "1" if _is_highlight(sp) else "0"
                        t.append(s)
                        h.append("".join(flag if not ch.isspace() else "0" for ch in s))
                    t.append("\n"); h.append("0")
                t.append("\n"); h.append("0")
    finally:
        doc.close()
    return "".join(t), "".join(h)


def _norm(t: str, h: str):
    """Collapse whitespace, keeping the highlight flags aligned."""
    ot, oh = [], []
    for ch, f in zip(t, h):
        if ch.isspace():
            if ot and ot[-1] != " ":
                ot.append(" "); oh.append("0")
        else:
            ot.append(ch); oh.append(f)
    while ot and ot[-1] == " ":
        ot.pop(); oh.pop()
    return "".join(ot), "".join(oh)


# ---------------------------------------------------------------- answer key
KEY_HEADER = re.compile(
    r"^[ \t]*(?:answer\s*key|answers?|answer\s*sheet|key|solutions?)\b[^\n\d]{0,40}$", re.I | re.M
)
KEY_LETTER = re.compile(r"(?<![\w])(\d{1,3})\s*[-.:)\]–]?\s*\(?\s*([A-Da-d])\s*\)?(?=[ \t]*(?:\d|$))", re.M)
KEY_DIGIT = re.compile(r"(?<![\w])(\d{1,3})\s*[-.:)\]–]\s*\(?\s*([1-4])\s*\)?(?=[ \t]*(?:\d|$))", re.M)
_IDX = {"a": 0, "b": 1, "c": 2, "d": 3, "1": 0, "2": 1, "3": 2, "4": 3}


def _pairs(rx, s):
    return [(int(m.group(1)), _IDX[m.group(2).lower()], m.start()) for m in rx.finditer(s)]


def _longest_run(pairs):
    best, cur = [], []
    for p in pairs:
        if cur and p[0] == cur[-1][0] + 1:
            cur.append(p)
        else:
            cur = [p]
        if len(cur) > len(best):
            best = cur[:]
    return best


def _split_key(text, hl):
    """Return (body_text, body_hl, {qno: answer_idx})."""
    for h in reversed(list(KEY_HEADER.finditer(text))):
        tail = text[h.end():]
        pairs = _pairs(KEY_LETTER, tail)
        if len(pairs) < 3:
            pairs = _pairs(KEY_DIGIT, tail)
        if len(pairs) >= 3:
            key = {}
            for n, i, _ in pairs:
                key.setdefault(n, i)
            return text[: h.start()], hl[: h.start()], key
    # no heading: look for a long 1,2,3,... run in the later part of the document
    run = _longest_run(_pairs(KEY_LETTER, text))
    if len(run) >= 5 and run[0][2] >= len(text) * 0.3:
        cut = text.rfind("\n", 0, run[0][2]) + 1
        return text[:cut], hl[:cut], {n: i for n, i, _ in run}
    return text, hl, {}


# ---------------------------------------------------------------- one question
_HEAD = r"\b(?:Ans(?:wer)?|Correct\s*(?:Answer|Option|Ans)?|Right\s*(?:Answer|Option)|उत्तर)"


def _answer_rx(digits):
    x = "A-Da-d1-4" if digits else "A-Da-d"
    return re.compile(
        _HEAD + r"\s*(?:(?:[:\-–—=.]|\bis\b)\s*(?:Option\s*)?\(?([%s])\)?|\(([%s])\))(?![A-Za-z0-9])" % (x, x),
        re.I,
    )


EXPLANATION = re.compile(r"\b(?:Explanation|Solution|Sol|Hint)\s*[:\-–—.]\s*(.*)$", re.I | re.S)
OPT_LETTER = re.compile(r"(?:\(([A-Da-d])\)\s*|(?<![\w.])([A-Da-d])[.)]\s+)")
OPT_DIGIT = re.compile(r"(?:\(([1-4])\)\s*|(?<![\w.,])([1-4])\)\s+)")


def _ans_from(rx, s):
    found = list(rx.finditer(s))
    if not found:
        return None, None
    m = found[-1]
    return _IDX[(m.group(1) or m.group(2)).lower()], m.start()


def _parse_block(qno, t, h, key, digits):
    t, h = _norm(t, h)
    issues, explanation, src = [], None, None
    arx = _answer_rx(digits)

    m = EXPLANATION.search(t)
    if m:
        explanation = m.group(1).strip() or None
        t, h = t[: m.start()].strip(), h[: m.start()]

    answer, pos = _ans_from(arx, t)
    if answer is not None:
        src = "inline"
        t, h = t[:pos].strip(), h[:pos]
    elif explanation:
        answer, _ = _ans_from(arx, explanation)
        src = "inline" if answer is not None else None
    if answer is None and qno in key:
        answer, src = key[qno], "key"

    rx = OPT_DIGIT if digits else OPT_LETTER
    ms = list(rx.finditer(t))
    labels = [(x.group(1) or x.group(2)).lower() for x in ms]
    want = list("1234") if digits else list("abcd")
    start = next((i for i in range(len(labels) - 3, -1, -1) if labels[i : i + 4] == want), None)

    options, question = [], t
    if start is None:
        issues.append("Could not find 4 options")
    else:
        seq = ms[start : start + 4]
        question = t[: seq[0].start()].strip()
        ticked, frac = [], []
        for j, mm in enumerate(seq):
            end = seq[j + 1].start() if j < 3 else len(t)
            seg, flg = t[mm.end() : end], h[mm.end() : end]
            nonspace = sum(1 for c in seg if not c.isspace()) or 1
            frac.append(flg.count("1") / nonspace)
            ticked.append(any(c in TICKS for c in seg))
            options.append("".join(c for c in seg if c not in TICKS).strip())
        if answer is None:
            if sum(ticked) == 1:
                answer, src = ticked.index(True), "tick"
            else:
                hot = [f >= 0.6 for f in frac]
                if sum(hot) == 1:
                    answer, src = hot.index(True), "highlight"
        if any(not o for o in options):
            issues.append("An option is empty")
    if not question:
        issues.append("Question text is empty")
    if answer is None:
        issues.append("No answer found - tap the correct option")

    return {
        "qno": qno, "text": question, "options": options, "answer": answer,
        "answer_src": src, "explanation": explanation, "issues": issues,
    }


# ---------------------------------------------------------------- whole document
def _split_questions(text, hl, delims):
    rx = re.compile(
        r"^[ \t]*(?:Q(?:uestion)?[ \t]*\.?[ \t]*)?(\d{1,3})[ \t]*[%s][ \t]*(?=\S)" % delims, re.M | re.I
    )
    marks, expected = [], None
    for m in rx.finditer(text):
        n = int(m.group(1))
        if expected is None or n == expected or (n == 1 and expected > 1):  # a new section may restart at 1
            marks.append((n, m.start(), m.end()))
            expected = n + 1
    out = []
    for i, (n, _, e) in enumerate(marks):
        end = marks[i + 1][1] if i + 1 < len(marks) else len(text)
        out.append((n, text[e:end], hl[e:end]))
    return out


def parse_pdf(data: bytes):
    """Return (questions, message, raw_preview)."""
    text, hl = extract_text(data)
    if len(text.strip()) < 50:
        return [], "No text found. This looks like a scanned PDF - run OCR on it first.", ""
    raw = re.sub(r"\n{3,}", "\n\n", text)[:2500]
    body, bhl, key = _split_key(text, hl)

    best, best_score = [], (-1, -1)
    for digits, delims in [(False, ".)"), (False, "."), (True, ".)"), (True, ".")]:
        qs = [_parse_block(n, t, h, key, digits) for n, t, h in _split_questions(body, bhl, delims)]
        score = (sum(1 for q in qs if len(q["options"]) == 4), len(qs))
        if score > best_score:
            best, best_score = qs, score

    if not best:
        return [], "No numbered questions found (expected '1.' '2.' ...). See the extracted text below.", raw
    with_ans = sum(1 for q in best if q["answer"] is not None)
    msg = f"Found {len(best)} questions, {best_score[0]} with 4 options, {with_ans} with answers."
    return best, msg, raw
