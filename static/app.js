'use strict';
/* RRB Station Master practice app - vanilla JS, no build step. */

// Sections as listed in CEN 08/2026 (CBT syllabus)
const SUBJECTS = ['Basic Science & Maths', 'Data Analysis & Interpretation', 'Logical Reasoning', 'Reading Comprehension', 'Mental Reasoning'];
// 100 Q / 120 min. The CEN gives 30+30+20+20; the 10/10 split of "Logical Capability" is an assumption.
const PATTERN = { 'Basic Science & Maths': 30, 'Data Analysis & Interpretation': 30, 'Logical Reasoning': 10, 'Reading Comprehension': 10, 'Mental Reasoning': 20 };
const CUTOFF = 40; // UR minimum % for CBT, from the CEN
const KEY = 'sm_exam_in_progress';
const SRC = { inline: 'From "Ans" line', key: 'From answer key', highlight: 'Bold/coloured option', tick: 'Tick mark', manual: 'Set by you' };
const L = ['A', 'B', 'C', 'D'];
const ICONS = {
  home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  test: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  upload: '<path d="M12 16V4M6 10l6-6 6 6M4 20h16"/>',
  library: '<path d="M4 4h4v16H4zM10 4h4v16h-4zM16 6l4-1 3 15-4 1z"/>',
};
const ic = n => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let timer = null, ex = null, parsed = null, cur = null;

// ---------- helpers ----------
async function api(path, opts = {}) {
  const r = await fetch('/api' + path, { credentials: 'same-origin', ...opts });
  if (r.status === 401) { showLogin(); throw new Error('Login required'); }
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.detail || r.statusText); }
  return r.json();
}
const post = (p, body) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
function toast(msg, ms = 3200) {
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
function banner(msg, kind = '') { const m = $('#msg'); if (m) m.innerHTML = msg ? `<div class="banner ${kind}" role="alert">${esc(msg)}</div>` : ''; }
const fmtTime = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0'); };
const fmtDate = d => new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
const tone = p => p < 40 ? 'lo' : p < 70 ? 'mid' : 'hi';

function shell(active, inner) {
  const tabs = [['home', 'Home', 'home'], ['builder', 'New test', 'test'], ['upload', 'Upload', 'upload'], ['library', 'Library', 'library']];
  app.innerHTML = `<div class="app">
    <nav class="nav" aria-label="Main"><div class="brand"><span class="lamp"></span><span>SM Practice<small>RRB CEN 08/2026</small></span></div>
      ${tabs.map(([k, n, i]) => `<button ${k === active ? 'aria-current="page"' : ''} onclick="go('${k}')">${ic(i)}<span>${n}</span></button>`).join('')}</nav>
    <main id="main">${inner}</main></div>`;
}
function go(v) { clearInterval(timer); ({ home, builder, upload, library })[v](); window.scrollTo(0, 0); }

// ---------- login ----------
function showLogin() {
  app.innerHTML = `<form class="card login" onsubmit="doLogin(event)"><h2>Enter your PIN</h2>
    <div class="field"><label for="pin">PIN</label><input id="pin" type="password" inputmode="numeric" autocomplete="current-password" autofocus></div>
    <button class="btn" style="width:100%">Open app</button></form>`;
}
async function doLogin(e) { e.preventDefault(); try { await post('/login', { pin: $('#pin').value }); start(); } catch (err) { toast(err.message); } }

// ---------- home ----------
function trendSvg(list) {
  const pts = list.slice(0, 12).reverse().map(a => pct(+a.score, +a.max_score));
  if (pts.length < 2) return '<p class="muted small">Take two tests to see your trend.</p>';
  const W = 600, H = 190, x = i => 34 + i * (W - 50) / (pts.length - 1), y = p => 160 - Math.max(0, Math.min(100, p)) * 1.35;
  return `<svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="Score trend">
    ${[0, 50, 100].map(g => `<text x="0" y="${y(g) + 4}">${g}%</text>`).join('')}
    <line class="cut" x1="30" x2="${W}" y1="${y(CUTOFF)}" y2="${y(CUTOFF)}"/><text x="${W - 120}" y="${y(CUTOFF) - 6}">UR cut-off ${CUTOFF}%</text>
    <polyline class="ln" points="${pts.map((p, i) => `${x(i)},${y(p)}`).join(' ')}"/>
    ${pts.map((p, i) => `<circle class="dot" cx="${x(i)}" cy="${y(p)}" r="4.5"><title>${p}%</title></circle>`).join('')}</svg>`;
}
async function home() {
  shell('home', '<p class="muted">Loading…</p>');
  let list; try { list = await api('/attempts'); } catch (e) { return; }
  const n = list.length, saved = localStorage.getItem(KEY);
  const pcts = list.map(a => pct(+a.score, +a.max_score));
  const avg = n ? Math.round(pcts.reduce((a, b) => a + b, 0) / n * 10) / 10 : 0;
  const agg = {};
  list.forEach(a => Object.entries(a.per_subject || {}).forEach(([s, v]) => { const o = agg[s] || (agg[s] = { c: 0, t: 0 }); o.c += v.correct; o.t += v.total; }));
  const subs = Object.entries(agg).map(([s, o]) => [s, pct(o.c, o.t)]).sort((a, b) => a[1] - b[1]);
  shell('home', `
    <section class="hero">
      <h1>${saved ? 'You have a test in progress' : 'Practise like it is exam day'}</h1>
      <p>${saved ? 'The timer kept running while you were away.' : 'Computer-based test, 100 questions, 120 minutes, one-third negative marking — the Station Master CBT pattern.'}</p>
      <div class="row">${saved
      ? `<button class="btn amber" onclick="resume()">Resume test</button><button class="btn ghost" onclick="discard()">Discard it</button>`
      : `<button class="btn amber" onclick="builder(true)">Start full mock</button><button class="btn ghost" onclick="go('builder')">Custom test</button>`}</div>
    </section>
    <div class="stats">
      <div class="stat"><b>${n}</b><span>tests taken</span></div>
      <div class="stat"><b>${n ? avg + '%' : '–'}</b><span>average score</span></div>
      <div class="stat"><b>${n ? Math.max(...pcts) + '%' : '–'}</b><span>best score</span></div>
      <div class="stat"><b>${n ? pcts[0] + '%' : '–'}</b><span>latest score</span></div>
    </div>
    ${n ? `<div class="grid2" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">
      <div class="card"><h2>Score trend</h2>${trendSvg(list)}</div>
      <div class="card"><h2>Weakest subjects first</h2>${subs.length ? subs.map(([s, p]) => `<div class="brow"><span>${esc(s)}</span><div class="track"><i class="${tone(p)}" style="width:${p}%"></i></div><b>${p}%</b></div>`).join('') : '<p class="muted small">No data yet.</p>'}</div></div>` : ''}
    <div class="card"><h2>Recent tests</h2>
      ${n ? list.slice(0, 10).map(a => `<div class="list-item"><div class="grow"><b>${esc(a.title)}</b>
        <div class="muted small">${fmtDate(a.created_at)} · ${a.total} questions · ${fmtTime(a.time_taken)}</div></div>
        <span class="score-pill">${a.score}/${a.max_score} · ${pct(+a.score, +a.max_score)}%</span>
        <button class="btn sm ghost" onclick="openAttempt('${a.id}')">Review</button></div>`).join('')
      : `<p class="muted">No tests yet. Upload a question PDF, then start a test.</p><button class="btn" onclick="go('upload')">Upload a PDF</button>`}
    </div>`);
}

// ---------- upload ----------
function upload() {
  parsed = null;
  shell('upload', `
    <h1>Upload questions</h1>
    <div id="msg"></div>
    <div class="card">
      <label class="drop" id="drop" for="f">${ic('upload')}<b id="fname">Choose a PDF or drop it here</b>
        <span class="muted small">Text PDFs only · numbered questions · options A–D or 1–4 · answers under each question or in an answer key</span>
        <input id="f" type="file" accept="application/pdf" onchange="$('#fname').textContent = this.files[0] ? this.files[0].name : 'Choose a PDF or drop it here'"></label>
      <div class="grid2">
        <div class="field"><label for="t">Paper title</label><input id="t" type="text" placeholder="e.g. Maths practice set 1"></div>
        <div class="field"><label for="s">Subject for these questions</label>
          <input id="s" type="text" list="subs" value="${SUBJECTS[0]}"><datalist id="subs">${SUBJECTS.map(s => `<option value="${esc(s)}">`).join('')}</datalist></div>
      </div>
      <button class="btn" id="pb" onclick="doParse()">Extract questions</button>
    </div>
    <div id="preview"></div>`);
  const d = $('#drop');
  ['dragenter', 'dragover'].forEach(e => d.addEventListener(e, ev => { ev.preventDefault(); d.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(e => d.addEventListener(e, ev => { ev.preventDefault(); d.classList.remove('over'); }));
  d.addEventListener('drop', ev => { const f = ev.dataTransfer.files[0]; if (f) { $('#f').files = ev.dataTransfer.files; $('#fname').textContent = f.name; } });
}
async function doParse() {
  const f = $('#f').files[0];
  if (!f) return banner('Choose a PDF first.');
  banner('');
  const fd = new FormData(); fd.append('file', f);
  const b = $('#pb'); b.disabled = true; b.textContent = 'Reading PDF…';
  try {
    const r = await api('/parse', { method: 'POST', body: fd });
    const subj = $('#s').value.trim() || SUBJECTS[0];
    parsed = {
      title: $('#t').value.trim() || f.name.replace(/\.pdf$/i, ''), message: r.message, raw: r.raw, filter: 'all',
      qs: r.questions.map(q => ({ ...q, subject: subj, options: [0, 1, 2, 3].map(i => q.options[i] || '') })),
    };
    renderPreview();
  } catch (e) { banner(e.message); }
  b.disabled = false; b.textContent = 'Extract questions';
}
const isValid = q => q.text.trim() && q.options.every(o => o.trim());
const needsWork = q => !isValid(q) || q.answer === null;
function cardHTML(i) {
  const q = parsed.qs[i], valid = isValid(q);
  const badge = q.answer === null ? '<span class="badge bad">No answer yet</span>'
    : `<span class="badge ${q.answer_src === 'manual' || q.answer_src === 'inline' || q.answer_src === 'key' ? 'good' : 'warn'}">${SRC[q.answer_src] || 'Set by you'}</span>`;
  return `<div class="pq ${!valid ? 'bad' : q.answer === null ? 'warn' : ''}" id="pq${i}">
    <div class="row"><b>Q${esc(q.qno)}</b>${badge}
      <input type="text" list="subs" aria-label="Subject" value="${esc(q.subject)}" style="max-width:240px" onchange="parsed.qs[${i}].subject = this.value">
      <button class="btn sm danger" style="margin-left:auto" onclick="parsed.qs.splice(${i},1); renderPreview()">Remove</button></div>
    <textarea aria-label="Question text" style="margin-top:.5rem" onchange="parsed.qs[${i}].text = this.value; refreshCard(${i})">${esc(q.text)}</textarea>
    <div class="opts">${q.options.map((o, k) => `<div class="opt-edit">
      <button class="ok-btn ${q.answer === k ? 'on' : ''}" title="Mark ${L[k]} as the correct answer" aria-pressed="${q.answer === k}" onclick="setAns(${i},${k})">${L[k]}</button>
      <input type="text" value="${esc(o)}" aria-label="Option ${L[k]}" onchange="parsed.qs[${i}].options[${k}] = this.value; refreshCard(${i})"></div>`).join('')}</div>
    <div class="muted small">Tap a letter to mark the correct answer.</div>
    ${q.issues.filter(x => !(x.startsWith('No answer') && q.answer !== null)).map(x => `<div class="issue">${esc(x)}</div>`).join('')}
  </div>`;
}
function refreshCard(i) { const el = $('#pq' + i); if (el) el.outerHTML = cardHTML(i); renderSummary(); }
function setAns(i, k) { const q = parsed.qs[i]; q.answer = q.answer === k ? null : k; q.answer_src = 'manual'; q.issues = q.issues.filter(x => !x.startsWith('No answer')); refreshCard(i); }
function renderSummary() {
  const qs = parsed.qs, ok = qs.filter(q => isValid(q) && q.answer !== null).length, noAns = qs.filter(q => q.answer === null).length;
  $('#sum').innerHTML = `<div class="grow"><b>${qs.length} questions found</b>
      <div class="muted small">${ok} ready · ${noAns} without an answer (they are saved but left out of tests until you set one)</div></div>
    <button class="btn green" onclick="savePaper()" ${qs.some(isValid) ? '' : 'disabled'}>Save ${qs.filter(isValid).length} to library</button>`;
}
function setFilter(f) { parsed.filter = f; renderPreview(); }
function renderPreview() {
  const qs = parsed.qs, f = parsed.filter;
  $('#preview').innerHTML = `
    ${parsed.message ? `<div class="banner info">${esc(parsed.message)}</div>` : ''}
    <div class="card row" id="sum"></div>
    <div class="card"><div class="row">
      <span class="muted small">Show:</span>
      ${[['all', 'All'], ['work', 'Needs attention'], ['noans', 'No answer']].map(([k, n]) => `<button class="chip" aria-pressed="${f === k}" onclick="setFilter('${k}')">${n}</button>`).join('')}
      <span class="muted small" style="margin-left:auto">Subject for all:</span>
      <input type="text" list="subs" id="bulk" style="max-width:220px" value="${esc(qs[0]?.subject || '')}">
      <button class="btn sm ghost" onclick="qs_all()">Apply</button></div></div>
    ${qs.map((q, i) => ({ q, i })).filter(({ q }) => f === 'all' || (f === 'work' && needsWork(q)) || (f === 'noans' && q.answer === null)).map(({ i }) => cardHTML(i)).join('')
    || '<p class="muted">Nothing in this filter.</p>'}
    <details class="raw card"><summary>Show text extracted from the PDF</summary>
      <p class="muted small">If questions were missed, compare with this. The parser needs lines like "1." and options like "(A)" or "(1)".</p><pre>${esc(parsed.raw || '')}</pre></details>`;
  renderSummary();
}
function qs_all() { const s = $('#bulk').value.trim(); if (s) { parsed.qs.forEach(q => q.subject = s); renderPreview(); toast('Subject applied to all'); } }
async function savePaper() {
  const qs = parsed.qs.filter(isValid);
  banner('');
  try {
    const r = await post('/papers', { title: parsed.title, questions: qs.map(q => ({ qno: +q.qno || null, subject: q.subject || SUBJECTS[0], text: q.text.trim(), options: q.options.map(o => o.trim()), answer: q.answer, explanation: q.explanation })) });
    toast(`Saved ${r.saved} questions`); library();
  } catch (e) { banner('Could not save: ' + e.message); window.scrollTo(0, 0); }
}

// ---------- library ----------
async function library() {
  shell('library', '<h1>Library</h1><p class="muted">Loading…</p>');
  let ps; try { ps = await api('/papers'); } catch (e) { return; }
  shell('library', `<h1>Library</h1><div class="card">
    ${ps.length ? ps.map(p => `<div class="list-item"><div class="grow"><b>${esc(p.title)}</b>
      <div class="muted small">${p.n_questions} questions · added ${fmtDate(p.created_at)}</div></div>
      <button class="btn sm danger" onclick="delPaper('${p.id}')">Delete</button></div>`).join('')
      : '<p class="muted">Nothing here yet.</p><button class="btn" onclick="go(\'upload\')">Upload your first PDF</button>'}</div>`);
}
async function delPaper(id) {
  if (!confirm('Delete this paper and all its questions?')) return;
  try { await api('/papers/' + id, { method: 'DELETE' }); library(); } catch (e) { toast(e.message); }
}

// ---------- test builder ----------
let bld = { papers: [], sel: new Set(), subs: [], durTouched: false };
async function builder(preset) {
  shell('builder', '<h1>New test</h1><p class="muted">Loading…</p>');
  try { bld.papers = await api('/papers'); } catch (e) { return; }
  bld.sel = new Set(); bld.durTouched = false;
  await loadSubs(); renderBuilder();
  if (preset === true) fillPattern();
}
async function loadSubs() { bld.subs = await api('/subjects?paper_ids=' + [...bld.sel].join(',')); }
function renderBuilder(keep = {}) {
  shell('builder', `<h1>New test</h1>
    <div class="card"><h2>Papers</h2>
      <p class="muted small">Leave all unticked to draw from every paper.</p>
      <div class="row">${bld.papers.map(p => `<label class="chip ${bld.sel.has(p.id) ? 'on' : ''}" style="font-weight:500;margin:0"><input type="checkbox" ${bld.sel.has(p.id) ? 'checked' : ''} onchange="togglePaper('${p.id}')">${esc(p.title)} (${p.n_questions})</label>`).join('') || '<span class="muted">No papers yet — upload one first.</span>'}</div></div>
    <div class="card"><h2>Questions per subject</h2>
      <div class="row" style="margin-bottom:.4rem">
        <button class="chip" onclick="fillPattern()">RRB pattern 30 / 30 / 10 / 10 / 20</button>
        <button class="chip" onclick="fillAll()">Use everything</button><button class="chip" onclick="fillNone()">Clear</button></div>
      ${bld.subs.length ? bld.subs.map(s => `<div class="sub-row"><b>${esc(s.subject)}</b><span class="muted small">${s.count} available</span>
        <input type="number" min="0" max="${s.count}" value="${keep[s.subject] ?? 0}" data-s="${esc(s.subject)}" aria-label="Questions from ${esc(s.subject)}" oninput="sumPicks()"></div>`).join('')
      : '<p class="muted">No questions with saved answers yet.</p>'}</div>
    <div class="card"><h2>Exam rules</h2>
      <div class="grid2">
        <div class="field"><label for="dur">Time (minutes)</label><input id="dur" type="number" min="1" value="120" oninput="bld.durTouched = true; sumPicks(true)"></div>
        <div class="field"><label for="mk">Marks per correct answer</label><input id="mk" type="number" min="0" step="any" value="1" oninput="sumPicks(true)"></div>
        <div class="field"><label for="neg">Negative marks per wrong answer</label><input id="neg" type="number" min="0" step="any" value="0.3333"></div></div>
      <div class="row" style="margin-bottom:.8rem"><span class="muted small">Negative marking:</span>
        <button class="chip" onclick="$('#neg').value='0.3333'">1/3 (RRB)</button><button class="chip" onclick="$('#neg').value='0.25'">1/4</button>
        <button class="chip" onclick="$('#neg').value='0.5'">1/2</button><button class="chip" onclick="$('#neg').value='0'">None</button></div>
      <label class="row" style="font-weight:400"><input type="checkbox" id="shuf" checked> Pick questions at random</label></div>
    <div class="dock"><div class="grow"><b id="tot">0</b> questions · <b id="mins">0</b> min · <b id="maxm">0</b> marks</div>
      <button class="btn amber" onclick="startExam()">Start test</button></div>`);
  sumPicks();
}
async function togglePaper(id) { const keep = readPicks(); bld.sel.has(id) ? bld.sel.delete(id) : bld.sel.add(id); await loadSubs(); renderBuilder(keep); }
function readPicks() { const o = {}; document.querySelectorAll('[data-s]').forEach(i => { o[i.dataset.s] = Math.max(0, Math.min(+i.max, Math.floor(+i.value) || 0)); }); return o; }
function sumPicks(noAuto) {
  const t = Object.values(readPicks()).reduce((a, b) => a + b, 0);
  if (!noAuto && !bld.durTouched) $('#dur').value = Math.max(1, Math.round(t * 1.2)); // RRB: 120 min per 100 Q
  $('#tot').textContent = t; $('#mins').textContent = $('#dur').value || 0; $('#maxm').textContent = Math.round(t * (+$('#mk').value || 0) * 100) / 100;
}
function setPicks(fn) { document.querySelectorAll('[data-s]').forEach(i => { i.value = Math.min(+i.max, fn(i.dataset.s, +i.max)); }); sumPicks(); }
const fillPattern = () => setPicks(s => PATTERN[s] || 0);
const fillAll = () => setPicks((s, m) => m);
const fillNone = () => setPicks(() => 0);

async function startExam() {
  const picks = readPicks(), total = Object.values(picks).reduce((a, b) => a + b, 0);
  if (!total) return toast('Pick at least one question');
  try {
    const r = await post('/exam/start', { picks: Object.fromEntries(Object.entries(picks).filter(([, n]) => n > 0)), paper_ids: [...bld.sel], shuffle: $('#shuf').checked });
    const dur = Math.max(1, +$('#dur').value || 1);
    ex = {
      questions: r.questions, answers: {}, marked: {}, visited: {}, cur: 0, marks_per_q: +$('#mk').value || 0, negative: +$('#neg').value || 0,
      duration_min: dur, endAt: Date.now() + dur * 60000, startedAt: Date.now(),
      title: 'Practice test · ' + new Date().toLocaleDateString([], { day: 'numeric', month: 'short' }),
    };
    persist(); runExam();
  } catch (e) { toast(e.message, 5000); }
}

// ---------- exam ----------
function persist() { try { localStorage.setItem(KEY, JSON.stringify(ex)); } catch (e) { } }
function resume() { try { ex = JSON.parse(localStorage.getItem(KEY)); runExam(); } catch (e) { discard(); } }
function discard() { localStorage.removeItem(KEY); ex = null; home(); }
function runExam() { clearInterval(timer); renderExam(); timer = setInterval(tick, 1000); tick(); }
function tick() {
  const left = Math.round((ex.endAt - Date.now()) / 1000), b = $('#clock');
  if (b) { b.textContent = fmtTime(left); b.classList.toggle('low', left <= 300); }
  if (left <= 0) { clearInterval(timer); toast('Time is up — submitting your test'); submitExam(true); }
}
const qStatus = i => { const id = ex.questions[i].id, a = ex.answers[id] !== undefined, m = ex.marked[id]; return a && m ? 'am' : m ? 'mr' : a ? 'an' : ex.visited[id] ? 'na' : 'nv'; };
function renderExam() {
  const q = ex.questions[ex.cur]; ex.visited[q.id] = 1;
  const subs = [...new Set(ex.questions.map(x => x.subject))], sel = ex.answers[q.id];
  const c = { an: 0, na: 0, nv: 0, mr: 0, am: 0 }; ex.questions.forEach((_, i) => c[qStatus(i)]++);
  const done = Object.keys(ex.answers).length, n = ex.questions.length;
  app.innerHTML = `<div class="exam">
    <div class="exam-top">
      <div class="ttl"><span class="lamp"></span>${esc(ex.title)}</div>
      <div class="prog"><small>${done} of ${n} answered</small><div class="track"><i style="width:${pct(done, n)}%"></i></div></div>
      <span class="board" id="clock" role="timer" aria-label="Time left">--:--</span>
      <button class="btn amber" onclick="askSubmit()">Submit</button>
    </div>
    <div class="exam-body">
      <section aria-label="Question">
        ${ex.failed ? `<div class="banner" role="alert">Could not reach the server. Your answers are safe on this device. <button class="btn sm" onclick="submitExam(true)">Try again</button></div>` : ''}
        <div class="tabs" role="tablist">${subs.map((s, si) => `<button class="tab" role="tab" aria-selected="${s === q.subject}" onclick="jumpSubject(${si})">${esc(s)}</button>`).join('')}</div>
        <div class="card">
          <div class="qhead"><span>Question ${ex.cur + 1} of ${n}</span><span>+${ex.marks_per_q} correct · −${+ex.negative.toFixed(2)} wrong</span></div>
          <div class="qtext">${esc(q.text)}</div>
          ${q.options.map((o, k) => `<button class="opt ${sel === k ? 'sel' : ''}" onclick="choose(${k})" aria-pressed="${sel === k}"><span class="k">${L[k]}</span><span>${esc(o)}</span></button>`).join('')}
          <div class="actions">
            <button class="btn ghost" onclick="nav(-1)" ${ex.cur === 0 ? 'disabled' : ''}>Previous</button>
            <button class="btn green" onclick="nav(1)">Save &amp; next</button>
            <button class="btn violet" onclick="markNext()">Mark for review</button>
            <button class="btn ghost" onclick="clearAns()">Clear</button></div>
        </div>
      </section>
      <aside aria-label="Question palette"><div class="card">
        <div class="legend"><span><i class="an" style="background:var(--green)">${c.an + c.am}</i>Answered</span><span><i style="background:var(--red)">${c.na}</i>Not answered</span>
          <span><i class="nv">${c.nv}</i>Not visited</span><span><i style="background:var(--violet)">${c.mr + c.am}</i>For review</span></div>
        <div class="palette">${ex.questions.map((x, i) => x.subject === q.subject ? `<button class="pn ${qStatus(i)} ${i === ex.cur ? 'cur' : ''}" onclick="goTo(${i})" aria-label="Question ${i + 1}">${i + 1}</button>` : '').join('')}</div>
        <p class="muted small" style="margin:.8rem 0 0">Keys: A–D choose · N next · P previous</p></div></aside>
    </div>
    <dialog id="dlg"><h2>Submit this test?</h2>
      <div class="tiles"><div class="tile"><b>${done}</b>answered</div><div class="tile"><b>${n - done}</b>not answered</div>
        <div class="tile"><b>${Object.keys(ex.marked).length}</b>marked for review</div><div class="tile"><b id="dleft">–</b>time left</div></div>
      <div class="row" style="justify-content:flex-end"><button class="btn ghost" onclick="$('#dlg').close()">Keep working</button>
        <button class="btn amber" onclick="$('#dlg').close(); submitExam(true)">Submit test</button></div></dialog>
  </div>`;
  tick(); persist();
}
function askSubmit() { $('#dleft').textContent = fmtTime((ex.endAt - Date.now()) / 1000); $('#dlg').showModal(); }
function choose(k) { ex.answers[ex.questions[ex.cur].id] = k; renderExam(); }
function clearAns() { delete ex.answers[ex.questions[ex.cur].id]; renderExam(); }
function nav(d) { ex.cur = Math.max(0, Math.min(ex.questions.length - 1, ex.cur + d)); renderExam(); }
function goTo(i) { ex.cur = i; renderExam(); }
function markNext() { ex.marked[ex.questions[ex.cur].id] = 1; nav(1); }
function jumpSubject(si) { const s = [...new Set(ex.questions.map(q => q.subject))][si], i = ex.questions.findIndex(q => q.subject === s); if (i >= 0) goTo(i); }
document.addEventListener('keydown', e => {
  if (!ex || !$('#clock') || $('#dlg')?.open || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  if (k.length === 1 && 'abcd'.includes(k)) choose('abcd'.indexOf(k)); else if (k === 'n') nav(1); else if (k === 'p') nav(-1);
});
async function submitExam() {
  clearInterval(timer);
  const used = Math.min(ex.duration_min * 60, Math.round((Date.now() - ex.startedAt) / 1000));
  try {
    const r = await post('/exam/submit', { question_ids: ex.questions.map(q => q.id), answers: ex.answers, time_taken: used, title: ex.title, marks_per_q: ex.marks_per_q, negative: ex.negative, duration_min: ex.duration_min });
    localStorage.removeItem(KEY); ex = null; openAttempt(r.id);
  } catch (e) { if (e.message === 'Login required') return; ex.failed = true; renderExam(); clearInterval(timer); }
}

// ---------- result & review ----------
async function openAttempt(id) {
  shell('home', '<p class="muted">Loading result…</p>');
  try { cur = await api('/attempts/' + id); } catch (e) { return; }
  renderResult();
}
function renderResult() {
  const a = cur, p = pct(+a.score, +a.max_score), C = 2 * Math.PI * 52;
  shell('home', `<h1>${esc(a.title)}</h1>
    <div class="card"><div class="row" style="gap:2rem">
      <div class="ring"><svg viewBox="0 0 120 120"><circle class="bg" cx="60" cy="60" r="52"/><circle class="fg ${p >= CUTOFF ? 'pass' : ''}" cx="60" cy="60" r="52" stroke-dasharray="${C * Math.max(0, Math.min(100, p)) / 100} ${C}"/></svg>
        <div><b>${p}%</b><span class="muted small">${a.score} / ${a.max_score}</span></div></div>
      <div class="grow">
        <div class="row" style="gap:1.6rem">
          <div><b style="font-size:1.6rem;color:var(--green)">${a.correct}</b><div class="muted small">correct</div></div>
          <div><b style="font-size:1.6rem;color:var(--red)">${a.wrong}</b><div class="muted small">wrong</div></div>
          <div><b style="font-size:1.6rem">${a.skipped}</b><div class="muted small">skipped</div></div>
          <div><b style="font-size:1.6rem">${pct(a.correct, a.correct + a.wrong)}%</b><div class="muted small">accuracy</div></div></div>
        <p class="muted small" style="margin:.8rem 0 0">${fmtTime(a.time_taken)} of ${a.config.duration_min} min · +${a.config.marks_per_q} / −${+(+a.config.negative).toFixed(2)} per question · ${p >= CUTOFF ? 'above' : 'below'} the ${CUTOFF}% UR cut-off</p></div></div></div>
    <div class="card"><h2>By subject</h2>${Object.entries(a.per_subject).map(([s, v]) => `<div class="srow"><div class="row"><b>${esc(s)}</b>
      <span class="muted">${v.correct} right · ${v.wrong} wrong · ${v.skipped} skipped · <b style="color:var(--ink)">${v.score}/${v.total * a.config.marks_per_q}</b></span></div>
      <div class="seg" title="correct / wrong / skipped"><i class="c" style="width:${pct(v.correct, v.total)}%"></i><i class="w" style="width:${pct(v.wrong, v.total)}%"></i><i class="s" style="width:${pct(v.skipped, v.total)}%"></i></div></div>`).join('')}</div>
    <div class="row"><button class="btn" onclick="renderReview('all')">Review answers</button><button class="btn ghost" onclick="renderReview('wrong')">Only wrong</button><button class="btn ghost" onclick="go('builder')">Take another test</button></div>`);
}
function renderReview(f) {
  const items = cur.questions.map((q, i) => ({ q, i })).filter(({ q }) => f === 'all' || (f === 'wrong' && q.chosen !== null && q.chosen !== q.answer) || (f === 'skipped' && q.chosen === null));
  shell('home', `<div class="row" style="margin-bottom:1rem"><button class="btn ghost" onclick="renderResult()">Back to result</button>
    ${['all', 'wrong', 'skipped'].map(x => `<button class="chip" aria-pressed="${x === f}" onclick="renderReview('${x}')">${x[0].toUpperCase() + x.slice(1)}</button>`).join('')}</div>
    ${items.length ? items.map(({ q, i }) => `<div class="card rv ${q.chosen === null ? '' : q.chosen === q.answer ? 'ok' : 'no'}">
      <div class="qhead"><span>Q${i + 1} · ${esc(q.subject)}</span><span>${q.chosen === null ? 'Skipped' : q.chosen === q.answer ? 'Correct' : 'Wrong'}</span></div>
      <div class="qtext">${esc(q.text)}</div>
      ${q.options.map((o, k) => `<div class="ro ${k === q.answer ? 'right' : k === q.chosen ? 'wrongc' : ''}"><b>${L[k]}.</b> ${esc(o)}${k === q.answer ? ' ✓' : ''}${k === q.chosen && k !== q.answer ? ' (your answer)' : ''}</div>`).join('')}
      ${q.explanation ? `<div class="expl"><b>Solution:</b> ${esc(q.explanation)}</div>` : ''}</div>`).join('') : '<p class="muted">Nothing to show here.</p>'}`);
}

// ---------- boot ----------
async function start() {
  try { const m = await fetch('/api/me', { credentials: 'same-origin' }).then(r => r.json()); if (m.auth_required && !m.authed) return showLogin(); } catch (e) { }
  if (localStorage.getItem(KEY)) { try { ex = JSON.parse(localStorage.getItem(KEY)); } catch (e) { ex = null; } if (ex && ex.endAt) return runExam(); }
  home();
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { });
start();
