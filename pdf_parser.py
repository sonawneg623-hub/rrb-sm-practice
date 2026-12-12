"""Extract MCQs from a text-based PDF.

Handles the layouts common in Indian exam PDFs:
  * options  A. / A) / (A) / (a)   or   (1) (2) (3) (4) / 1) 2) 3) 4)
  * answers  "Ans: B", "Ans. (b)", "Correct Answer: C", "Answer - 2", "Ans (d)" under each question
  * answers  in an "Answer Key" section at the end (with or without a heading)
  * answers  shown by a bold / coloured option, or a tick mark next to it
Scanned (image-only) PDFs need OCR first.
"""
import base64
import re

import pymupdf

TICKS = "✓✔☑✅"
FIG_RX = re.compile(r"\s*⟦fig:(\d+)⟧\s*")   # placeholder for a graph/table/image found in reading order
# a blank answer sheet ("1. A B C D", one row per question) is not an answer key
OMR_RX = re.compile(r"(?<![\w])\d{1,3}\s*[.)]?\s+A\s+B\s+C\s+D(?=\s*(?:\n|$))", re.M)


# ---------------------------------------------------------------- extraction
def _is_highlight(span) -> bool:
    font = (span.get("font") or "").lower()
    bold = bool(span.get("flags", 0) & 16) or "bold" in font or "black" in font
    c = span.get("color", 0)
    r, g, b = (c >> 16) & 255, (c >> 8) & 255, c & 255
    coloured = (max(r, g, b) - min(r, g, b)) > 60 and max(r, g, b) < 245  # saturated, not grey
    return bold or coloured


_SUP = str.maketrans("0123456789+-=()ni", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ")
_SUB = str.maketrans("0123456789+-=()", "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎")


def _shift(text, table, mark):
    """Render raised/lowered text as unicode super/subscripts, else as ^x / ^(xy) / _x."""
    core = text.strip()
    if not core:
        return text
    lead, trail = text[: len(text) - len(text.lstrip())], text[len(text.rstrip()):]
    if all(ord(c) in table or c.isspace() for c in core):
        return lead + core.translate(table) + trail
    return lead + (mark + core if len(core) == 1 else mark + "(" + core + ")") + trail


def _line_text(spans):
    """Join the spans of one line, turning superscripts/subscripts into 10⁶, 4², H₂O, xⁿ⁺¹."""
    real = [sp for sp in spans if sp["text"].strip()]
    if not real:
        return "".join(sp["text"] for sp in spans), "0" * sum(len(sp["text"]) for sp in spans)
    base = max(real, key=lambda sp: len(sp["text"].strip()))
    bsize, by = base["size"], base["origin"][1]
    t_parts, h_parts = [], []
    for sp in spans:
        txt = sp["text"]
        if txt.strip() and sp is not base:
            small = sp["size"] < bsize * 0.85
            dy = sp["origin"][1] - by
            if sp.get("flags", 0) & 1 or (small and dy < -0.12 * bsize):
                txt = _shift(txt, _SUP, "^")
            elif small and dy > 0.08 * bsize:
                txt = _shift(txt, _SUB, "_")
        flag = "1" if _is_highlight(sp) else "0"
        t_parts.append(txt)
        h_parts.append("".join(flag if not ch.isspace() else "0" for ch in txt))
    return "".join(t_parts), "".join(h_parts)


_PAGE_NO = re.compile(r"^\s*(?:page\s*\d+(?:\s*(?:of|/)\s*\d+)?|\d+\s*/\s*\d+)\s*$", re.I)
_BUBBLES = re.compile(r"^\s*(?:mark|tick|circle|your answer)?\s*:?\s*(?:\(\s*[A-Da-d]\s*\)\s*){3,}$", re.I)
_LOOKS_LIKE_OPTION = re.compile(r"^\s*[\(\[]?[A-Da-d1-4][\)\].]|^\s*ans", re.I)


def _merge_boxes(boxes, gap):
    """boxes: list of (x0,y0,x1,y1,kind,count). Merge boxes that touch (within `gap`)."""
    n = len(boxes)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for i in range(n):
        a = boxes[i]
        for j in range(i + 1, n):
            b = boxes[j]
            if a[0] - gap <= b[2] and b[0] - gap <= a[2] and a[1] - gap <= b[3] and b[1] - gap <= a[3]:
                parent[find(i)] = find(j)
    groups = {}
    for i, bx in enumerate(boxes):
        g = groups.setdefault(find(i), [bx[0], bx[1], bx[2], bx[3], bx[4], 0])
        g[0], g[1], g[2], g[3] = min(g[0], bx[0]), min(g[1], bx[1]), max(g[2], bx[2]), max(g[3], bx[3])
        g[4] = "img" if "img" in (g[4], bx[4]) else "vec"
        g[5] += bx[5]
    return [tuple(g) for g in groups.values()]


def _page_figures(page, lines):
    """Rectangles of graphs / pictures / ruled tables on the page (images + clusters of vector drawing)."""
    pw, ph = page.rect.width, page.rect.height
    boxes = []
    for im in page.get_image_info():
        x0, y0, x1, y1 = im["bbox"]
        if (x1 - x0) < 30 or (y1 - y0) < 30 or (x1 - x0) * (y1 - y0) > 0.85 * pw * ph:
            continue
        boxes.append((x0, y0, x1, y1, "img", 1))
    try:
        drawings = page.get_drawings()
    except Exception:
        drawings = []
    vec = []
    for d in drawings:
        r = d["rect"]
        w, h = r.width, r.height
        if w > 0.6 * pw and h < 45:           # heading bands and full-width rules
            continue
        if w * h > 0.9 * pw * ph:
            continue
        vec.append((r.x0, r.y0, r.x1, r.y1, "vec", 1))
    if len(vec) <= 1200:
        boxes += vec
    out = []
    for x0, y0, x1, y1, kind, cnt in _merge_boxes(boxes, 6):
        if (x1 - x0) < 60 or (y1 - y0) < 40:
            continue
        if kind == "vec" and cnt < 3:
            continue
        if kind == "vec":                      # a box drawn around ordinary text is not a figure
            inside = [L["t"] for L in lines if x0 <= (L["bbox"][0] + L["bbox"][2]) / 2 <= x1 and y0 <= (L["bbox"][1] + L["bbox"][3]) / 2 <= y1]
            if any(re.search(r"\(\s*[A-Da-d]\s*\)", t) or len(t) > 70 for t in inside):
                continue
        out.append((x0, y0, x1, y1, kind))
    return sorted(out, key=lambda r: r[1])


def _extract_doc(doc):
    """Return (text, hl, figs). hl[i]=='1' if text[i] was bold/coloured. Graphs/tables are replaced in the
    text by a placeholder token and listed in figs as (page_no, rect)."""
    pages = []
    for page in doc:
        lines = []
        for block in page.get_text("dict")["blocks"]:
            if block.get("type") != 0:
                continue
            for line in block["lines"]:
                t, h = _line_text(line["spans"])
                lines.append({"t": t, "h": h, "bbox": tuple(line["bbox"])})
        pages.append((page, lines))

    sig = lambda t: re.sub(r"\d+", "#", t.strip().lower())
    edge = []
    for _, lines in pages:
        ends = lines[:3] + lines[-3:]
        edge.append({sig(L["t"]) for L in ends if sum(c.isalpha() for c in L["t"]) >= 4   # real words, not "12."
                     and not _LOOKS_LIKE_OPTION.match(L["t"])})
    need = max(2, -(-len(pages) * 2 // 5))
    counts = {}
    for sset in edge:
        for sg in sset:
            counts[sg] = counts.get(sg, 0) + 1
    repeated = {sg for sg, c in counts.items() if c >= need} if len(pages) > 1 else set()

    out_t, out_h, figs = [], [], []
    for pno, (page, lines) in enumerate(pages):
        n = len(lines)
        kept = []
        for i, L in enumerate(lines):
            at_edge = i < 3 or i >= n - 3
            if _PAGE_NO.match(L["t"]) or _BUBBLES.match(L["t"]) or (at_edge and sig(L["t"]) in repeated):
                continue
            kept.append(L)
        rects = _page_figures(page, kept)
        pending = []
        for r in rects:
            figs.append((pno, r[:4]))
            pending.append((r, len(figs) - 1))
        for L in kept:
            cx, cy = (L["bbox"][0] + L["bbox"][2]) / 2, (L["bbox"][1] + L["bbox"][3]) / 2
            if any(r[0] <= cx <= r[2] and r[1] <= cy <= r[3] for r, _ in pending):
                continue                       # this text belongs to a figure (axis labels, table cells)
            while pending and L["bbox"][1] > pending[0][0][1] + 1:
                tok = f"⟦fig:{pending.pop(0)[1]}⟧"
                out_t.append(tok + "\n"); out_h.append("0" * (len(tok) + 1))
            out_t.append(L["t"] + "\n"); out_h.append(L["h"] + "0")
        for r, k in pending:
            tok = f"⟦fig:{k}⟧"
            out_t.append(tok + "\n"); out_h.append("0" * (len(tok) + 1))
    return "".join(out_t), "".join(out_h), figs


def _cut_spans(t, h, rx, repl=" "):
    """Replace every match of rx by `repl`, keeping the highlight string aligned."""
    ot, oh, last = [], [], 0
    for m in rx.finditer(t):
        ot.append(t[last:m.start()]); oh.append(h[last:m.start()])
        ot.append(repl); oh.append("0" * len(repl)); last = m.end()
    ot.append(t[last:]); oh.append(h[last:])
    return "".join(ot), "".join(oh)


def extract_text(data: bytes):
    """Plain (text, hl) for the AI chunker: no figure placeholders."""
    doc = pymupdf.open(stream=data, filetype="pdf")
    try:
        t, h, _ = _extract_doc(doc)
    finally:
        doc.close()
    return _cut_spans(t, h, FIG_RX)


def _render_fig(doc, page_no, rect, max_w=900):
    """Crop the figure from the page and return it as a data: URL (PNG, or JPEG if large)."""
    page = doc[page_no]
    r = pymupdf.Rect(rect[0] - 4, rect[1] - 4, rect[2] + 4, rect[3] + 4) & page.rect
    scale = min(2.5, max_w / max(r.width, 1))
    pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=r, alpha=False)
    data, mime = pix.tobytes("png"), "png"
    if len(data) > 350_000:
        data, mime = pix.tobytes("jpeg", jpg_quality=80), "jpeg"
    return f"data:image/{mime};base64," + base64.b64encode(data).decode()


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


_HEADING = re.compile(r"^[ \t]*[A-Z0-9][A-Z0-9 &|/:.,()'’\-–—]{9,}$")
_SMALL = {"and", "of", "the", "in", "to", "for", "a", "an", "on", "vs", "with", "or", "from", "at", "by"}


def _is_heading_line(line, hline):
    """Section titles ("Speed and Velocity", "ANSWER SHEET", "— End of question paper —") that follow the
    last option of a question and must not be glued onto it."""
    s = line.strip()
    if not s or "⟦fig:" in s:
        return False
    if re.match(r"^[\s—–\-*_]*end of\b", s, re.I):
        return True
    if re.match(r"^\(?\s*(?:ans|answer|correct|right|key|sol|solution|explanation|hint)\b", s, re.I):
        return False                                          # answer / solution lines belong to the question
    chars = [i for i, c in enumerate(line) if not c.isspace()]
    if len(chars) >= 3 and sum(1 for i in chars if i < len(hline) and hline[i] == "1") >= 0.9 * len(chars):
        return True                                           # a fully bold line
    words = s.split()
    if _HEADING.match(line) and len(words) >= 2 and sum(c.isalpha() for c in s) >= 6:
        return True                                           # ALL CAPS
    if 2 <= len(words) <= 9 and ":" not in s and not re.search(r"[\d.;?,]$|\d", s):
        core = [w.strip(",()") for w in words]
        if all(w[:1].isupper() or w.lower() in _SMALL for w in core if w) and sum(w[:1].isupper() for w in core if w) >= 2:
            return True                                       # Title Case
    return False


def _trim_tail(t, h, digits):
    """Cut everything after the 4th option's own line once a section heading starts."""
    rx = OPT_DIGIT if digits else OPT_LETTER
    ms = list(rx.finditer(t))
    labels = [(x.group(1) or x.group(2)).lower() for x in ms]
    want = list("1234") if digits else list("abcd")
    start = next((i for i in range(len(labels) - 3, -1, -1) if labels[i : i + 4] == want), None)
    if start is None:
        return t, h
    i = ms[start + 3].end()
    while i < len(t) and t[i] in " \t\n":
        i += 1
    eol = t.find("\n", i)                                     # the last option's own line is kept
    if eol == -1:
        return t, h
    pos = eol + 1
    while pos < len(t):
        nl = t.find("\n", pos)
        nl = len(t) if nl == -1 else nl
        if _is_heading_line(t[pos:nl], h[pos:nl]):
            return t[:pos], h[:pos]
        pos = nl + 1
    return t, h


def _parse_block(qno, t, h, key, digits):
    t, h = _trim_tail(t, h, digits)
    t, h = _norm(t, h)
    fig_ids = [int(x) for x in FIG_RX.findall(t)]
    t, h = _cut_spans(t, h, FIG_RX)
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
        if options and len(options[3]) > 300:
            issues.append("Option D is very long - extra text from the PDF may have been captured")
    if not question:
        issues.append("Question text is empty")
    if answer is None:
        issues.append("No answer found - tap the correct option")

    return {
        "qno": qno, "text": question, "options": options, "answer": answer,
        "answer_src": src, "explanation": explanation, "issues": issues,
        "fig": fig_ids[0] if fig_ids else None, "image": None,
    }


# ---------------------------------------------------------------- whole document
def _split_questions(text, hl, delims):
    rx = re.compile(
        r"^[ \t]*(?:Q(?:uestion)?[ \t]*\.?[ \t]*)?(\d{1,3})[ \t]*[%s]\s*(?=\S)" % delims, re.M | re.I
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
    """Return (questions, message, raw_preview). Each question may carry an `image` (data: URL)."""
    doc = pymupdf.open(stream=data, filetype="pdf")
    try:
        text, hl, figs = _extract_doc(doc)
        if len(FIG_RX.sub("", text).strip()) < 50:
            return [], "No text found. This looks like a scanned PDF - run OCR on it first.", ""
        raw = FIG_RX.sub(" [figure] ", re.sub(r"\n{3,}", "\n\n", text))[:2500]
        text, hl = _cut_spans(text, hl, OMR_RX, "")          # blank bubble sheet: "1. A B C D" per question
        body, bhl, key = _split_key(text, hl)

        best, best_score = [], (-1, -1)
        for digits, delims in [(False, ".)"), (False, "."), (True, ".)"), (True, ".")]:
            qs = [_parse_block(n, t, h, key, digits) for n, t, h in _split_questions(body, bhl, delims)]
            score = (sum(1 for q in qs if len(q["options"]) == 4), len(qs))
            if score > best_score:
                best, best_score = qs, score

        skipped = []
        if best_score[0] >= 3:                                # numbered lines with no options = instructions etc.
            skipped = [q for q in best if not q["options"]]
            best = [q for q in best if q["options"]]
        if not best:
            return [], "No numbered questions found (expected '1.' '2.' ...). See the extracted text below.", raw

        cache = {}
        for q in best:                                        # crop each graph / table once
            k = q.pop("fig", None)
            if k is not None:
                if k not in cache:
                    try:
                        cache[k] = _render_fig(doc, figs[k][0], figs[k][1])
                    except Exception:
                        cache[k] = None
                q["image"] = cache[k]
    finally:
        doc.close()

    with_ans = sum(1 for q in best if q["answer"] is not None)
    n_img = sum(1 for q in best if q["image"])
    msg = f"Found {len(best)} questions, {sum(1 for q in best if len(q['options']) == 4)} with 4 options, {with_ans} with answers"
    msg += f", {n_img} with a graph or figure." if n_img else "."
    if skipped:
        msg += f' Skipped {len(skipped)} numbered line(s) without options (e.g. "{skipped[0]["text"][:40]}").'
    return best, msg, raw
