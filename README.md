# SM Practice - RRB Station Master (CEN 08/2026) mock-test PWA

FastAPI + Supabase + a no-build JS front end that installs as a PWA.

## What it does
- Upload a text PDF -> questions, options and answers are extracted -> you review/fix -> saved to Supabase.
- Build a test: choose papers, questions per subject, time, marks per question, negative marking
  (1/3 preset = RRB). "RRB pattern" button fills 30/30/10/10/20 = 100 Q in 120 min.
- Exam screen like the RRB CBT: countdown, section tabs, question palette
  (answered / not answered / not visited / marked), Save & Next, Mark for Review, Clear.
- Survives refresh and phone lock: state is kept on the device and the timer uses an end-time.
- Result with subject-wise breakdown, accuracy, and a review of every question with solutions.

## 1. Supabase
1. Create a project at supabase.com.
2. SQL Editor -> paste `schema.sql` -> Run.
3. Project Settings -> API: copy the Project URL and the `service_role` key.
   The key stays on the server (Render env var). Never put it in front-end code or commit it.

### Upgrading an existing database (topics)
If you already ran `schema.sql` before, run just these two lines in the SQL editor:
```
alter table questions add column if not exists topic text;
create index if not exists questions_topic_idx on questions(subject, topic);
```

## Optional: AI with Groq (free)
Not needed for normal text PDFs. It helps with messy layouts and tags topics automatically.
1. Sign in at https://console.groq.com -> API Keys -> Create API Key (no card needed).
2. Set `GROQ_API_KEY` (locally and in Render). Default model: `llama-3.3-70b-versatile` (`GROQ_MODEL` to change).
3. On the Upload page two buttons appear: "AI: tag topics" and "AI: re-read PDF".
The free tier is rate-limited (about 30 requests/min, 12K tokens/min), so large PDFs are read in small parts.
The AI only copies answers that are written in the PDF; it never solves questions for you.

## 2. Run locally
```
python -m venv .venv && source .venv/bin/activate     # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env     # fill in values, then load them, e.g.:  export $(grep -v '^#' .env | xargs)
uvicorn main:app --reload
```
Open http://localhost:8000

## 3. Deploy on Render
1. Push this folder to a GitHub repo.
2. Render -> New -> Blueprint (it reads `render.yaml`), or New -> Web Service with:
   - Build: `pip install -r requirements.txt`
   - Start: `uvicorn main:app --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips="*"`
3. Set env vars: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `APP_PIN`, `SECRET_KEY`.
4. Open the URL on your phone -> browser menu -> "Install app" / "Add to Home screen".

Note: Render's free plan sleeps after ~15 min idle; the first open can take about a minute.

## PDF format tips
The parser understands: options `A.` `A)` `(A)` `(a)` or `(1)` `1)`; answers as `Ans: B`, `Ans. (b)`,
`Correct Answer: C`, `Answer - 2`; an "Answer Key" list at the end (with or without a heading);
or the correct option shown in bold / colour / with a tick. Each question in the preview shows where its
answer came from, and you can tap any option letter to set or fix the answer. "Show text extracted from the PDF"
helps when a layout isn't recognised.

- Questions numbered `1.` `2.` ... ; options `A.` / `A)` / `(A)` (4 options).
- Answers as `Ans: B` after each question, or an "Answer Key" heading at the end with `1-B 2-C ...`.
- Optional `Solution: ...` after the answer is saved as the explanation.
- Scanned (image) PDFs have no text - OCR them first. Diagrams/figures are not extracted.
- Hindi/bilingual PDFs: question text comes through, but check the preview before saving.

## Weak-area analysis and time management
Open the **Analysis** tab. After a few tests it ranks your topics by how much focus they need and tells you why
(low accuracy, many skipped, too slow for the ~72 s per question the real exam allows, or rushing).
Time per question is recorded from the first test taken after this update; older tests still count for accuracy.
A topic is only judged once it has at least 5 questions of data.

## How topics are detected on upload
1. The topic you pick, if any.
2. A topic named in the title or file name (e.g. `..._Units_and_Measurements_Mock_Test_02.pdf`).
3. A keyword guess from each question's text.
4. If a Groq key is set, anything still untagged is tagged by AI automatically.

## Page URLs (routing)
Every screen has its own address, so refresh, back/forward and bookmarks all work:

| URL | Screen |
|---|---|
| `/` | Home |
| `/practice`, `/practice/topic`, `/practice/mock` | Practice builder (subject mode, topic mode, full-mock preset) |
| `/analysis` | Weak areas and time management |
| `/upload` | Upload a PDF |
| `/library`, `/library/<subject>`, `/library/<subject>/<topic>` | Library drill-down, e.g. `/library/basic-science-and-maths/percentages` (`untagged` for untagged questions) |
| `/test/<id>`, `/test/<id>/review/<all\|wrong\|skipped>` | A finished test's result and review |
| `/exam` | The test in progress |

While a test is running, the back button is blocked so you cannot leave it by accident.

## Graphs, tables and figures
The parser crops pictures, charts and ruled tables out of the PDF and attaches each one to its question
(shown in the preview, the exam and the review; tap a figure to enlarge it). They are stored in the database
as images, so run this once in Supabase if you set the database up earlier:
```
alter table questions add column if not exists image text;
```
One figure per question is kept. Use "Remove figure" in the preview if a crop is wrong.

## PDFs with no answer key
If a PDF has no answers (a blank answer sheet is ignored), use **AI: suggest answers** (needs `GROQ_API_KEY`).
Answers it suggests are marked "AI guess - verify" and can be reviewed with the "AI guessed" filter before saving.
They are guesses: always check them. Questions that depend on a graph are left unanswered because the AI only reads text.

## Miscellaneous tests
A random mix of questions from many topics, like the real paper. Start one from:
- **Home** > Miscellaneous test, or **Practice** > Miscellaneous tab (`/practice/misc`)
- **Library** > Miscellaneous test (all subjects) on the subject list, or "this subject" inside a subject
Choose 10 / 20 / 30 / 50 / all questions and whether negative marking applies. An all-subjects mix shows one
combined question palette; a one-subject mix draws from all of that subject's topics.

## Optional AI coach for each test
On a finished test's result page (needs `GROQ_API_KEY`), nothing runs by itself. Two buttons start it:
- **Analyse this test with AI**: a summary, time-management tips, strong and weak concepts and next steps, built from that
  test's real numbers (per-topic results and time per question).
- **Explain my mistakes**: a short explanation for each wrong or skipped question, shown in the Review.
  "AI: explain this" in the Review does a single question. Graph questions are skipped (the AI cannot see graphs).
Results are saved with the test, so they are still there when you reopen it. Run once in Supabase:
```
alter table attempts add column if not exists ai jsonb;
```
AI text is guidance and can be wrong: check it against your own working.
