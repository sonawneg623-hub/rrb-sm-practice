'use strict';
/* RRB Station Master practice app - vanilla JS, no build step. */

const CUTOFF = 40; // UR minimum % for the CBT, from the CEN
const KEY = 'sm_exam_in_progress';
const SRC = { inline: 'From "Ans" line', key: 'From answer key', highlight: 'Bold/coloured option', tick: 'Tick mark', ai: 'AI read it - check', aisolve: 'AI guess - verify', manual: 'Set by you' };
const L = ['A', 'B', 'C', 'D'];
const ICONS = {
  home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  test: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  upload: '<path d="M12 16V4M6 10l6-6 6 6M4 20h16"/>',
  library: '<path d="M4 4h4v16H4zM10 4h4v16h-4zM16 6l4-1 3 15-4 1z"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
};
const ic = n => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;
const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let timer = null, ex = null, parsed = null, cur = null, SYL = [], AI = false;

// ---------- helpers ----------
async function api(path, opts = {}) {
  const r = await fetch('/api' + path, { credentials: 'same-origin', ...opts });
  if (r.status === 401) { showLogin(); throw new Error('Login required'); }
  if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.detail || r.statusText); }
  return r.json();
}
const post = (p, body) => api(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
function zoomImg(src) {
  const d = document.createElement('dialog'); d.className = 'zoom';
  d.innerHTML = `<img src="${src}" alt="Figure, enlarged"><div class="muted small" style="text-align:center;padding:.5rem">Tap anywhere to close</div>`;
  d.addEventListener('close', () => d.remove()); d.addEventListener('click', () => d.close());
  document.body.appendChild(d); d.showModal();
}
function toast(msg, ms = 3200) {
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
function banner(msg, kind = '') { const m = $('#msg'); if (m) m.innerHTML = msg ? `<div class="banner ${kind}" role="alert">${esc(msg)}</div>` : ''; }
const fmtTime = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0'); };
const fmtDate = d => new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : 0;
const tone = p => p < 40 ? 'lo' : p < 70 ? 'mid' : 'hi';
const subjectsList = () => SYL.map(s => s.subject);
const topicsOf = sub => (SYL.find(s => s.subject === sub) || { topics: [] }).topics;
const patternOf = sub => (SYL.find(s => s.subject === sub) || { pattern: 0 }).pattern;
const ord = s => { const i = SYL.findIndex(x => x.subject === s); return i < 0 ? 99 : i; };
async function ensureSyl() { if (!SYL.length) SYL = await api('/syllabus'); }

function shell(active, inner) {
  const tabs = [['home', 'Home', 'home'], ['builder', 'Practice', 'test'], ['analysis', 'Analysis', 'chart'], ['upload', 'Upload', 'upload'], ['library', 'Library', 'library']];
  app.innerHTML = `<div class="app">
    <nav class="nav" aria-label="Main"><div class="brand"><span class="lamp"></span><span>SM Practice<small>RRB CEN 08/2026</small></span></div>
      ${tabs.map(([k, n, i]) => `<button ${k === active ? 'aria-current="page"' : ''} onclick="go('${k}')">${ic(i)}<span>${n}</span></button>`).join('')}</nav>
    <main id="main">${inner}</main></div>`;
}
function showError(active, e, retry) {
  if (e && e.message === 'Login required') return;
  shell(active, `<div class="banner" role="alert"><b>Something went wrong.</b><br>${esc(e && e.message || e)}</div><button class="btn" onclick="${retry}">Try again</button>`);
}
// ---------- routing: every screen has its own URL (History API) ----------
const PATHS = { home: '/', builder: '/practice', analysis: '/analysis', upload: '/upload', library: '/library' };
const TITLES = { '': 'Home', practice: 'Practice', analysis: 'Analysis', upload: 'Upload', library: 'Library', test: 'Result', exam: 'Test in progress' };
const slug = s => String(s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function go(v) { to(PATHS[v] || '/'); }
function to(path, replace = false) {
  if (location.pathname + location.search !== path) history[replace ? 'replaceState' : 'pushState'](null, '', path);
  route();
}
window.addEventListener('popstate', () => route());
async function route() {
  const seg = location.pathname.split('/').filter(Boolean).map(decodeURIComponent), first = seg[0] || '';
  window.scrollTo(0, 0);
  if (ex && first !== 'exam') {                      // the back button must not abandon a running test
    history.pushState(null, '', '/exam'); if (!ex.locked) toast('Submit or finish your test first'); return;
  }
  if (first !== 'exam') clearInterval(timer);
  document.title = (TITLES[first] || 'Home') + ' · SM Practice';
  switch (first) {
    case '': return home();
    case 'practice': return builder(seg[1] === 'topic' ? 'topic' : seg[1] === 'misc' ? 'misc' : seg[1] === 'mock' ? true : undefined);
    case 'analysis': return analysis();
    case 'upload': return upload();
    case 'library': return library(seg[1], seg[2]);
    case 'test': return seg[1] ? showAttempt(seg[1], seg[2] === 'review' ? (seg[3] || 'all') : null) : to('/', true);
    case 'exam':
      if (!ex) { try { ex = JSON.parse(localStorage.getItem(KEY)); } catch (e) { ex = null; } }
      if (ex && ex.endAt) return runExam();
      ex = null; return to('/', true);
    default: return to('/', true);
  }
}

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
  let list, A = null; try { [list, A] = await Promise.all([api('/attempts'), api('/analytics').catch(() => null)]); } catch (e) { return showError('home', e, "go('home')"); }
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
      : `<button class="btn amber" onclick="to('/practice/mock')">Start full mock</button><button class="btn ghost" onclick="to('/practice/topic')">Practice a topic</button><button class="btn ghost" onclick="to('/practice/misc')">Miscellaneous test</button>`}</div>
    </section>
    <div class="stats">
      <div class="stat"><b>${n}</b><span>tests taken</span></div>
      <div class="stat"><b>${n ? avg + '%' : '–'}</b><span>average score</span></div>
      <div class="stat"><b>${n ? Math.max(...pcts) + '%' : '–'}</b><span>best score</span></div>
      <div class="stat"><b>${n ? pcts[0] + '%' : '–'}</b><span>latest score</span></div>
    </div>
    ${n ? `<div class="grid2 wide">
      <div class="card"><h2>Score trend</h2>${trendSvg(list)}</div>
      <div class="card"><h2>Weakest subjects first</h2>${subs.length ? subs.map(([s, p]) => `<div class="brow"><span>${esc(s)}</span><div class="track"><i class="${tone(p)}" style="width:${p}%"></i></div><b>${p}%</b></div>`).join('') : '<p class="muted small">No data yet.</p>'}</div></div>` : ''}
    ${A && A.focus.length ? `<div class="card"><div class="row"><h2 class="grow" style="margin:0">Focus on these next</h2><button class="btn sm ghost" onclick="go('analysis')">Full analysis</button></div>
      ${A.focus.map(i => A.topics[i]).map(t => `<div class="arow"><div class="grow"><b>${esc(t.topic || 'Untagged')}</b><div class="muted small">${esc(t.reasons[0] || t.mastery + '% correct')}</div></div><div class="amast"><div class="track"><i class="${masteryTone(t.mastery)}" style="width:${t.mastery}%"></i></div><b>${t.mastery}%</b></div></div>`).join('')}</div>` : ''}
    <div class="card" id="hist"></div>`);
  hist.all = list; renderHistory();
}

// ---------- test history (filter by date, sort) ----------
const hist = { date: '', sort: 'new', all: [] };
const dkey = d => new Date(d).toLocaleDateString('en-CA'); // local YYYY-MM-DD
const prettyDay = k => new Date(k + 'T00:00:00').toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
const SORTS = { new: 'Newest first', old: 'Oldest first', high: 'Highest score', low: 'Lowest score' };
function setHistDate(v) { hist.date = v || ''; renderHistory(); }
function setHistSort(v) { hist.sort = v; renderHistory(); }
function renderHistory() {
  const el = $('#hist'); if (!el) return;
  const all = hist.all, days = {};
  all.forEach(a => { const k = dkey(a.created_at); days[k] = (days[k] || 0) + 1; });
  const keys = Object.keys(days).sort().reverse();
  const sc = a => pct(+a.score, +a.max_score);
  const rows = all.filter(a => !hist.date || dkey(a.created_at) === hist.date).sort((x, y) =>
    hist.sort === 'old' ? new Date(x.created_at) - new Date(y.created_at) : hist.sort === 'high' ? sc(y) - sc(x) : hist.sort === 'low' ? sc(x) - sc(y) : new Date(y.created_at) - new Date(x.created_at));
  const shown = hist.date ? rows : rows.slice(0, 6);
  const note = !all.length || (hist.date && !rows.length) ? '' : hist.date
    ? `${rows.length} test${rows.length === 1 ? '' : 's'} on ${prettyDay(hist.date)}`
    : `Showing ${shown.length} of ${all.length} tests — pick a date to see that day's tests`;
  el.innerHTML = `<div class="hist-head"><h2>Test history</h2>
    <div class="hist-tools">
      <input type="date" id="hd" aria-label="Show tests from this date" value="${esc(hist.date)}" max="${dkey(new Date())}" onchange="setHistDate(this.value)">
      <select aria-label="Sort tests" onchange="setHistSort(this.value)">${Object.entries(SORTS).map(([k, n]) => `<option value="${k}" ${hist.sort === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>
    ${all.length ? `<div class="day-chips" role="group" aria-label="Dates with tests">
      <button class="chip" aria-pressed="${!hist.date}" onclick="setHistDate('')">All dates</button>
      ${keys.slice(0, 14).map(k => `<button class="chip" aria-pressed="${hist.date === k}" onclick="setHistDate('${k}')">${prettyDay(k).replace(/, \d{4}$/, '')} · ${days[k]}</button>`).join('')}</div>` : ''}
    <p class="muted small" style="margin:.2rem 0 .8rem">${note}</p>
    ${shown.length ? `<div class="tcards">${shown.map(a => `<div class="tcard">
        <div class="grow"><b>${esc(a.title)}</b><div class="muted small">${fmtDate(a.created_at)}<br>${a.total} questions · ${fmtTime(a.time_taken)}</div></div>
        <div class="tc-foot"><span class="score-pill">${a.score}/${a.max_score} · ${sc(a)}%</span><button class="btn sm ghost" onclick="to('/test/${a.id}')">Review</button></div></div>`).join('')}</div>`
    : all.length ? `<p class="muted">No tests on ${prettyDay(hist.date)}.</p><button class="btn sm" onclick="setHistDate('')">Show all dates</button>`
      : `<p class="muted">No tests yet. Upload a question PDF, then start a test.</p><button class="btn" onclick="go('upload')">Upload a PDF</button>`}`;
}

// ---------- analysis: weak areas + time management ----------
const an = { data: null, subject: '' };
const masteryTone = m => m < 40 ? 'lo' : m < 70 ? 'mid' : 'hi';
function flagsOf(x) {
  const f = [];
  if (x.pace && x.pace > 1.4) f.push(['Slow', 'bad']);
  if (x.pace && x.pace < 0.55 && x.accuracy !== null && x.accuracy < 60) f.push(['Rushing', 'warn']);
  if (x.skip_rate >= 25) f.push(['Many skipped', 'warn']);
  return f.map(([t, k]) => `<span class="badge ${k}">${t}</span>`).join('');
}
async function analysis() {
  shell('analysis', '<h1>Analysis</h1><p class="muted">Crunching your tests…</p>');
  try { an.data = await api('/analytics'); } catch (e) { return showError('analysis', e, "go('analysis')"); }
  an.subject = ''; renderAnalysis();
}
function renderAnalysis() {
  const d = an.data, o = d.overall;
  if (!d.tests || !o.n) return shell('analysis', `<h1>Analysis</h1><div class="card"><p class="muted">Take a test and your weak topics, accuracy and time per question will show up here.</p><button class="btn" onclick="go('builder')">Start practising</button></div>`);
  const subs = [...new Set(d.topics.map(t => t.subject))].sort((a, b) => ord(a) - ord(b));
  const focus = d.focus.map(i => ({ ...d.topics[i], i }));
  const list = d.topics.map((t, i) => ({ ...t, i })).filter(t => !an.subject || t.subject === an.subject);
  const pace = o.pace ? (o.pace > 1.15 ? `${o.avg_time}s <span class="muted small">vs ${o.target_time}s</span>` : `${o.avg_time}s <span class="muted small">on pace</span>`) : '–';
  shell('analysis', `<h1>Analysis</h1>
    <p class="muted">Based on ${plural(d.tests, 'test')} · ${plural(o.n, 'question')} seen.</p>
    <div class="stats">
      <div class="stat"><b>${o.mastery}%</b><span>answered correctly</span></div>
      <div class="stat"><b>${o.accuracy ?? '–'}${o.accuracy !== null ? '%' : ''}</b><span>accuracy when attempted</span></div>
      <div class="stat"><b>${o.skip_rate}%</b><span>left unanswered</span></div>
      <div class="stat"><b>${pace}</b><span>time per question</span></div></div>

    <div class="card"><div class="row"><h2 class="grow" style="margin:0">Focus on these first</h2>
      ${focus.some(f => f.available) ? `<button class="btn amber" onclick="anPracticeFocus()">Practise all ${focus.length}</button>` : ''}</div>
      ${focus.length ? focus.map(f => `<div class="focus">
        <div class="grow"><b>${esc(f.topic || 'Untagged')}</b> <span class="muted small">· ${esc(f.subject)}</span>
          <div class="track" style="margin:.45rem 0"><i class="${masteryTone(f.mastery)}" style="width:${Math.max(f.mastery, 3)}%"></i></div>
          <div class="muted small">${f.mastery}% correct · ${plural(f.n, 'question')} seen</div>
          <ul class="why">${f.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul></div>
        <button class="btn sm ghost" onclick="anPractice(${f.i})" ${f.available ? '' : 'disabled'}>${f.available ? 'Practise ' + Math.min(10, f.available) : 'No questions'}</button></div>`).join('')
      : `<p class="muted" style="margin-top:.6rem">${d.topics.some(t => t.enough) ? 'No weak topics right now — keep taking mixed tests.' : `Not enough data yet. A topic needs at least ${d.min_n} answered questions before it can be judged.`}</p>`}</div>

    <div class="card"><h2>Time management</h2>
      ${d.has_time ? '' : '<p class="muted small">Time per question is recorded from your next test onwards.</p>'}
      ${d.tips.length ? `<ul class="why tips">${d.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : (d.has_time ? '<p class="muted">Your pace looks fine. Keep an eye on slow topics below.</p>' : '')}
      ${d.subjects.filter(x => x.avg_time).map(x => { const w = Math.min(x.pace, 2) / 2 * 100; return `<div class="paceRow"><div class="row"><b>${esc(x.subject)}</b><span class="muted small">${x.avg_time}s avg · ${x.target_time}s available</span></div>
        <div class="pacebar"><i class="${x.pace > 1.15 ? 'lo' : 'hi'}" style="width:${w}%"></i><u title="time available"></u></div></div>`; }).join('')}
    </div>

    <div class="card"><h2>All topics</h2>
      <div class="day-chips" style="margin-bottom:.7rem"><button class="chip" aria-pressed="${!an.subject}" onclick="an.subject='';renderAnalysis()">All subjects</button>
        ${subs.map(sb => `<button class="chip" aria-pressed="${an.subject === sb}" onclick="an.subject='${esc(sb).replace(/'/g, '')}';renderAnalysis()">${esc(sb)}</button>`).join('')}</div>
      ${list.map(t => `<div class="arow ${t.enough ? '' : 'dim'}"><div class="grow"><b>${esc(t.topic || 'Untagged')}</b>
        <div class="muted small">${t.enough ? `${t.correct} right · ${t.wrong} wrong · ${t.skipped} skipped${t.avg_time ? ` · ${t.avg_time}s avg` : ''}` : `${t.n} of ${d.min_n} questions needed`}</div>
        ${t.enough ? `<div class="flags">${flagsOf(t)}</div>` : ''}</div>
        <div class="amast"><div class="track"><i class="${masteryTone(t.mastery)}" style="width:${t.mastery}%"></i></div><b>${t.mastery}%</b></div></div>`).join('') || '<p class="muted">No topics for this subject yet.</p>'}
    </div>`);
}
function anPractice(i) {
  const t = an.data.topics[i], n = Math.min(10, t.available);
  if (!n) return toast('No questions with answers in this topic yet');
  launch({ topic_picks: [{ subject: t.subject, topic: t.topic, n }], paper_ids: [], shuffle: true }, Math.max(5, Math.round(n * 1.2)), (t.topic || 'Untagged') + ' practice');
}
function anPracticeFocus() {
  const picks = an.data.focus.map(i => an.data.topics[i]).filter(t => t.available).map(t => ({ subject: t.subject, topic: t.topic, n: Math.min(8, t.available) }));
  if (!picks.length) return toast('No questions available for these topics yet');
  const n = picks.reduce((a, p) => a + p.n, 0);
  launch({ topic_picks: picks, paper_ids: [], shuffle: true }, Math.max(5, Math.round(n * 1.2)), 'Weak-area practice');
}

// ---------- upload ----------
async function upload() {
  parsed = null;
  try { await ensureSyl(); } catch (e) { return showError('upload', e, "go('upload')"); }
  shell('upload', `
    <h1>Upload questions</h1>
    <div id="msg"></div>
    <div class="card">
      <label class="drop" id="drop" for="f">${ic('upload')}<b id="fname">Choose a PDF or drop it here</b>
        <span class="muted small">Text PDFs · numbered questions · options A–D or 1–4 · answers under each question or in an answer key</span>
        <input id="f" type="file" accept="application/pdf" onchange="$('#fname').textContent = this.files[0] ? this.files[0].name : 'Choose a PDF or drop it here'"></label>
      <div class="grid3">
        <div class="field"><label for="t">Paper title</label><input id="t" type="text" placeholder="e.g. Percentages set 1"></div>
        <div class="field"><label for="s">Subject</label><select id="s" onchange="fillTopics()">${subjectsList().map(s => `<option>${esc(s)}</option>`).join('')}</select></div>
        <div class="field"><label for="tp">Topic</label><select id="tp"></select></div>
      </div>
      <button class="btn" id="pb" onclick="doParse()">Extract questions</button>
    </div>
    <div id="preview"></div>`);
  fillTopics();
  const d = $('#drop');
  ['dragenter', 'dragover'].forEach(e => d.addEventListener(e, ev => { ev.preventDefault(); d.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(e => d.addEventListener(e, ev => { ev.preventDefault(); d.classList.remove('over'); }));
  d.addEventListener('drop', ev => { const f = ev.dataTransfer.files[0]; if (f) { $('#f').files = ev.dataTransfer.files; $('#fname').textContent = f.name; } });
}
function fillTopics() {
  $('#tp').innerHTML = '<option value="">Auto-detect from the question text</option>' + topicsOf($('#s').value).map(t => `<option>${esc(t)}</option>`).join('');
}
function newQ(q, subject, topic) { return { ...q, subject, topic: q.topic ?? topic ?? null, options: [0, 1, 2, 3].map(i => q.options[i] || '') }; }
async function doParse() {
  const f = $('#f').files[0];
  if (!f) return banner('Choose a PDF first.');
  banner('');
  const fd = new FormData(); fd.append('file', f); fd.append('subject', $('#s').value); fd.append('topic', $('#tp').value); fd.append('title', $('#t').value.trim());
  const b = $('#pb'); b.disabled = true; b.textContent = 'Reading PDF…';
  try {
    const r = await api('/parse', { method: 'POST', body: fd });
    const subj = $('#s').value;
    parsed = { title: $('#t').value.trim() || f.name.replace(/\.pdf$/i, ''), message: r.message, raw: r.raw, filter: 'all', qs: r.questions.map(q => newQ(q, subj, null)) };
    renderPreview();
    if (AI && parsed.qs.some(q => !q.topic)) aiTopics();   // fill the gaps automatically when AI is on
  } catch (e) { banner(e.message); }
  b.disabled = false; b.textContent = 'Extract questions';
}
const isValid = q => q.text.trim() && q.options.every(o => o.trim());
const needsWork = q => !isValid(q) || q.answer === null;
function cardHTML(i) {
  const q = parsed.qs[i], valid = isValid(q);
  const badge = q.answer === null ? '<span class="badge bad">No answer yet</span>'
    : `<span class="badge ${['manual', 'inline', 'key'].includes(q.answer_src) ? 'good' : 'warn'}">${SRC[q.answer_src] || 'Set by you'}</span>`;
  return `<div class="pq ${!valid ? 'bad' : q.answer === null ? 'warn' : ''}" id="pq${i}">
    <div class="row pq-head"><b>Q${esc(q.qno ?? i + 1)}</b>${badge}
      <select aria-label="Subject" onchange="parsed.qs[${i}].subject = this.value; parsed.qs[${i}].topic = null; refreshCard(${i})">${subjectsList().map(s => `<option ${s === q.subject ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
      <select aria-label="Topic" onchange="parsed.qs[${i}].topic = this.value || null"><option value="">Untagged</option>${topicsOf(q.subject).map(t => `<option ${t === q.topic ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
      <button class="btn sm danger" onclick="parsed.qs.splice(${i},1); renderPreview()">Remove</button></div>
    ${q.image ? `<div class="pimg"><img src="${q.image}" alt="Extracted figure" onclick="zoomImg(this.src)"><button class="btn sm ghost" onclick="parsed.qs[${i}].image = null; refreshCard(${i})">Remove figure</button></div>` : ''}
    <textarea aria-label="Question text" onchange="parsed.qs[${i}].text = this.value; refreshCard(${i})">${esc(q.text)}</textarea>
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
      <div class="muted small">${ok} ready · ${noAns} without an answer (saved, but left out of tests until you set one)</div></div>
    <button class="btn green" onclick="savePaper()" ${qs.some(isValid) ? '' : 'disabled'}>Save ${qs.filter(isValid).length} to library</button>`;
}
function setFilter(f) { parsed.filter = f; renderPreview(); }
function applyTopicAll() { const t = $('#bulk').value || null; parsed.qs.forEach(q => { q.topic = t; }); renderPreview(); toast('Topic applied to all'); }
function renderPreview() {
  const qs = parsed.qs, f = parsed.filter, sub = $('#s').value;
  $('#preview').innerHTML = `
    ${parsed.message ? `<div class="banner info">${esc(parsed.message)}</div>` : ''}
    <div class="card row" id="sum"></div>
    <div class="card"><div class="row">
      <span class="muted small">Show:</span>
      ${[['all', 'All'], ['work', 'Needs attention'], ['noans', 'No answer'], ...(qs.some(q => q.answer_src === 'aisolve') ? [['ai', 'AI guessed']] : [])].map(([k, n]) => `<button class="chip" aria-pressed="${f === k}" onclick="setFilter('${k}')">${n}</button>`).join('')}</div>
      <div class="row tools">
        <select id="bulk" aria-label="Topic for all"><option value="">Untagged</option>${topicsOf(sub).map(t => `<option>${esc(t)}</option>`).join('')}</select>
        <button class="btn sm ghost" onclick="applyTopicAll()">Set topic for all</button>
        ${AI ? `${qs.some(q => q.answer === null && !q.image) ? '<button class="btn sm ghost" onclick="aiSolve()">AI: suggest answers</button>' : ''}<button class="btn sm ghost" onclick="aiTopics()">AI: tag topics</button><button class="btn sm ghost" onclick="aiExtract()">AI: re-read PDF</button>`
      : `<span class="muted small">AI tools are off. Add GROQ_API_KEY on the server to turn them on (free).</span>`}</div></div>
    ${qs.map((q, i) => ({ q, i })).filter(({ q }) => f === 'all' || (f === 'work' && needsWork(q)) || (f === 'noans' && q.answer === null) || (f === 'ai' && q.answer_src === 'aisolve')).map(({ i }) => cardHTML(i)).join('')
    || '<p class="muted">Nothing in this filter.</p>'}
    <details class="raw card"><summary>Show text extracted from the PDF</summary>
      <p class="muted small">If questions were missed, compare with this. Powers appear as 10⁶ or x^(n+1).</p><pre>${esc(parsed.raw || '')}</pre></details>`;
  renderSummary();
}
async function aiExtract() {
  const f = $('#f').files[0]; if (!f) return;
  const subject = $('#s').value, topic = $('#tp').value;
  const fd = new FormData(); fd.append('file', f); fd.append('subject', subject); fd.append('topic', topic); fd.append('want_chunks', 'true');
  try {
    banner('Preparing the PDF for AI…', 'info');
    const r = await api('/parse', { method: 'POST', body: fd });
    const all = []; let failed = 0, lastErr = '';
    for (let i = 0; i < r.chunks.length; i++) {
      banner(`AI is reading part ${i + 1} of ${r.chunks.length}…`, 'info');
      try { all.push(...(await post('/ai/extract', { text: r.chunks[i], subject, topic })).questions); }
      catch (e) { failed++; lastErr = e.message; }
    }
    if (!all.length) return banner('AI found no questions. ' + lastErr);
    parsed = { title: $('#t').value.trim() || f.name.replace(/\.pdf$/i, ''), raw: r.raw, filter: 'all', qs: all.map(q => newQ(q, subject, topic || null)),
      message: `AI read ${all.length} questions${failed ? ` (${failed} part(s) failed: ${lastErr})` : ''}. Answers marked "AI read it" were copied from the PDF text — please spot-check.` };
    banner(''); renderPreview();
  } catch (e) { banner(e.message); }
}
async function aiSolve() {
  const todo = parsed.qs.map((q, i) => i).filter(i => parsed.qs[i].answer === null && !parsed.qs[i].image && isValid(parsed.qs[i]));
  if (!todo.length) return toast('Nothing to solve');
  let done = 0;
  try {
    for (let s = 0; s < todo.length; s += 6) {
      const idx = todo.slice(s, s + 6); banner(`AI is solving questions ${s + 1}–${s + idx.length} of ${todo.length}…`, 'info');
      const r = await post('/ai/solve', { questions: idx.map(i => ({ text: parsed.qs[i].text, options: parsed.qs[i].options })) });
      r.answers.forEach((a, k) => {
        const q = parsed.qs[idx[k]];
        if (a.answer !== null) { q.answer = a.answer; q.answer_src = 'aisolve'; q.issues = q.issues.filter(x => !x.startsWith('No answer')); done++;
          if (!q.explanation && a.work) q.explanation = 'AI-generated solution (check it): ' + a.work; }
      });
    }
    parsed.filter = 'ai'; renderPreview(); banner(`AI suggested answers for ${done} of ${todo.length} questions. They are guesses - check each one before saving.`, 'info');
  } catch (e) { banner(e.message); }
}
async function aiTopics() {
  const todo = parsed.qs.map((q, i) => i).filter(i => !parsed.qs[i].topic);
  if (!todo.length) return toast('All questions already have a topic');
  let done = 0;
  try {
    for (let s = 0; s < todo.length; s += 20) {
      const idx = todo.slice(s, s + 20); banner(`AI is tagging topics ${s + 1}–${s + idx.length} of ${todo.length}…`, 'info');
      const bySub = {}; idx.forEach(i => (bySub[parsed.qs[i].subject] ||= []).push(i));
      for (const [sub, ids] of Object.entries(bySub)) {
        const r = await post('/ai/topics', { subject: sub, texts: ids.map(i => parsed.qs[i].text + ' ' + parsed.qs[i].options.join(' | ')) });
        r.topics.forEach((t, k) => { if (t) { parsed.qs[ids[k]].topic = t; done++; } });
      }
    }
    banner(''); renderPreview(); toast(`Tagged ${done} questions`);
  } catch (e) { banner(e.message); }
}
async function savePaper() {
  const qs = parsed.qs.filter(isValid);
  banner('');
  try {
    const r = await post('/papers', { title: parsed.title, questions: qs.map(q => ({ qno: +q.qno || null, subject: q.subject, topic: q.topic || null, text: q.text.trim(), options: q.options.map(o => o.trim()), answer: q.answer, explanation: q.explanation, image: q.image || null })) });
    toast(`Saved ${r.saved} questions`); lib.t = 0; to('/library');
  } catch (e) { banner('Could not save: ' + e.message); window.scrollTo(0, 0); }
}

// ---------- library: subject > topic > PDFs ----------
let lib = { data: null, t: 0, subject: null, topic: null, subs: [], tops: [] };
async function library(sSlug, tSlug) {
  if (!lib.data || Date.now() - lib.t > 30000) {
    shell('library', '<h1>Library</h1><p class="muted">Loading…</p>');
    try { await ensureSyl(); lib.data = await api('/library'); lib.t = Date.now(); } catch (e) { return showError('library', e, "go('library')"); }
  }
  libFromSlugs(sSlug, tSlug); renderLibrary();
}
function libFromSlugs(ss, ts) {
  const rows = lib.data.rows, names = [...new Set([...subjectsList(), ...rows.map(r => r.subject)])];
  lib.subject = ss ? names.find(n => slug(n) === ss) || null : null; lib.topic = null;
  if (lib.subject && ts) {
    const tops = [...new Set(rows.filter(r => r.subject === lib.subject).map(r => r.topic))];
    lib.topic = ts === 'untagged' ? (tops.includes('') ? '' : null) : (tops.find(t => t && slug(t) === ts) ?? null);
  }
}
function libPath() {
  let p = '/library';
  if (lib.subject) { p += '/' + slug(lib.subject); if (lib.topic !== null) p += '/' + (lib.topic ? slug(lib.topic) : 'untagged'); }
  return p;
}
async function libReload() {
  try { lib.data = await api('/library'); lib.t = Date.now(); } catch (e) { return showError('library', e, "go('library')"); }
  renderLibrary(); history.replaceState(null, '', libPath());   // renderLibrary may have stepped up a level
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const sumRows = rs => ({ q: rs.reduce((a, r) => a + r.count, 0), ans: rs.reduce((a, r) => a + r.answered, 0), pdfs: new Set(rs.map(r => r.paper_id)).size });
function libSubject(i) { to('/library/' + slug(lib.subs[i])); }
function libTopic(i) { to('/library/' + slug(lib.subject) + '/' + (lib.tops[i] ? slug(lib.tops[i]) : 'untagged')); }
function libUp(level) { to(level === 0 ? '/library' : '/library/' + slug(lib.subject)); }
function renderLibrary() {
  const { papers, rows } = lib.data, pmap = Object.fromEntries(papers.map(p => [p.id, p]));
  if (!rows.length) return shell('library', `<h1>Library</h1><div class="card"><p class="muted">Nothing here yet. Upload a PDF and choose its subject and topic.</p><button class="btn" onclick="go('upload')">Upload your first PDF</button></div>`);
  if (lib.subject && !rows.some(r => r.subject === lib.subject)) { lib.subject = null; lib.topic = null; }   // e.g. after deleting the last PDF
  if (lib.topic !== null && !rows.some(r => r.subject === lib.subject && r.topic === lib.topic)) lib.topic = null;
  const all = sumRows(rows);
  const crumbs = `<nav class="crumbs" aria-label="Library path"><button onclick="libUp(0)" ${lib.subject ? '' : 'aria-current="page"'}>Library</button>
    ${lib.subject ? `<span>›</span><button onclick="libUp(1)" ${lib.topic === null ? 'aria-current="page"' : ''}>${esc(lib.subject)}</button>` : ''}
    ${lib.topic !== null ? `<span>›</span><button aria-current="page">${esc(lib.topic || 'Untagged')}</button>` : ''}</nav>`;
  let body;
  if (!lib.subject) {                                              // level 1: subjects
    const names = [...new Set([...subjectsList(), ...rows.map(r => r.subject)])].sort((a, b) => ord(a) - ord(b));
    lib.subs = names;
    body = `<p class="muted">${plural(all.q, 'question')} in ${plural(all.pdfs, 'PDF')}. Choose a subject.</p>
      <div class="row" style="margin-bottom:.9rem"><button class="btn amber" onclick="miscDialog('')">Miscellaneous test · all subjects</button></div>
      <div class="lcards">${names.map((sub, i) => {
      const rs = rows.filter(r => r.subject === sub), t = sumRows(rs), nt = new Set(rs.map(r => r.topic)).size;
      return `<button class="lcard ${t.q ? '' : 'empty'}" onclick="libSubject(${i})"><b>${esc(sub)}</b>
          <span>${t.q ? `${plural(t.q, 'question')} · ${plural(t.pdfs, 'PDF')}` : 'No questions yet'}</span>
          <span class="muted small">${t.q ? plural(nt, 'topic') + ' with questions' : 'Upload a PDF for this subject'}</span></button>`;
    }).join('')}</div>`;
  } else if (lib.topic === null) {                                 // level 2: topics of the subject
    const rs = rows.filter(r => r.subject === lib.subject), present = [...new Set(rs.map(r => r.topic))];
    const known = topicsOf(lib.subject), tops = [...known.filter(t => present.includes(t)), ...present.filter(t => t && !known.includes(t)), ...(present.includes('') ? [''] : [])];
    lib.tops = tops;
    const t = sumRows(rs), missing = known.filter(x => !present.includes(x));
    body = `<p class="muted">${plural(t.q, 'question')} in ${plural(t.pdfs, 'PDF')}. Choose a topic.</p>
      <div class="row" style="margin-bottom:.9rem"><button class="btn amber" onclick="miscDialog(lib.subject)">Miscellaneous test · this subject</button></div>
      <div class="lcards">${tops.map((tp, i) => {
      const r2 = sumRows(rs.filter(r => r.topic === tp));
      return `<button class="lcard" onclick="libTopic(${i})"><b>${esc(tp || 'Untagged')}</b><span>${plural(r2.q, 'question')} · ${plural(r2.pdfs, 'PDF')}</span>
          ${r2.ans < r2.q ? `<span class="small" style="color:var(--red)">${r2.q - r2.ans} without an answer</span>` : '<span class="muted small">all have answers</span>'}</button>`;
    }).join('')}</div>
      ${missing.length ? `<details class="card raw" style="margin-top:1rem"><summary>Topics with no questions yet (${missing.length})</summary><div class="row" style="margin-top:.6rem">${missing.map(m => `<span class="chip">${esc(m)}</span>`).join('')}</div></details>` : ''}`;
  } else {                                                         // level 3: PDFs in the topic
    const rs = rows.filter(r => r.subject === lib.subject && r.topic === lib.topic), t = sumRows(rs);
    body = `<div class="row" style="margin-bottom:.8rem"><p class="muted grow" style="margin:0">${plural(t.q, 'question')} in ${plural(t.pdfs, 'PDF')}.</p>
        <button class="btn amber" onclick="libPractice()" ${t.ans ? '' : 'disabled'}>Practice ${Math.min(10, t.ans)} questions</button></div>
      <div class="card">${rs.map(r => { const p = pmap[r.paper_id] || { title: 'Unknown PDF', n_questions: r.count, created_at: '' }; return `<div class="pdf-row">
        <div class="grow"><b>${esc(p.title)}</b>
          <div class="muted small"><b style="color:var(--ink)">${plural(r.count, 'question')}</b> in this topic${p.n_questions > r.count ? ` · ${p.n_questions} in the whole PDF` : ''}${p.created_at ? ' · added ' + fmtDate(p.created_at) : ''}</div>
          ${r.answered < r.count ? `<div class="small" style="color:var(--red)">${r.count - r.answered} without an answer</div>` : ''}</div>
        <button class="btn sm danger" onclick="libDelete('${r.paper_id}')">Delete PDF</button></div>`; }).join('')}</div>`;
  }
  shell('library', `<h1>Library</h1>${crumbs}${body}`);
}
function libPractice() {
  const rs = lib.data.rows.filter(r => r.subject === lib.subject && r.topic === lib.topic), ans = sumRows(rs).ans;
  if (!ans) return toast('No questions with answers here yet');
  const n = Math.min(10, ans);
  launch({ topic_picks: [{ subject: lib.subject, topic: lib.topic, n }], paper_ids: [], shuffle: true }, Math.max(5, Math.round(n * 1.2)), (lib.topic || 'Untagged') + ' practice');
}
async function libDelete(id) {
  const p = lib.data.papers.find(x => x.id === id);
  if (!confirm(`Delete "${p ? p.title : 'this PDF'}" and all ${p ? p.n_questions : ''} of its questions (in every subject and topic)?`)) return;
  try { await api('/papers/' + id, { method: 'DELETE' }); } catch (e) { return toast(e.message); }
  toast('PDF deleted'); libReload();
}

// ---------- practice builder ----------
let bld = { papers: [], sel: new Set(), subs: [], tops: [], mode: 'subject', durTouched: false };
async function builder(preset) {
  shell('builder', '<h1>Practice</h1><p class="muted">Loading…</p>');
  try {
    await ensureSyl(); bld.papers = await api('/papers');
    bld.sel = new Set(); bld.durTouched = false; bld.mode = preset === 'topic' ? 'topic' : preset === 'misc' ? 'misc' : 'subject';
    await loadSubs();
  } catch (e) { return showError('builder', e, "go('builder')"); }
  renderBuilder();
  if (preset === true) fillPattern();
}
async function loadSubs() {
  const r = await api('/subjects?paper_ids=' + [...bld.sel].join(','));
  bld.subs = r.subjects.sort((a, b) => ord(a.subject) - ord(b.subject));
  bld.tops = r.topics.sort((a, b) => ord(a.subject) - ord(b.subject) || a.topic.localeCompare(b.topic));
}
function setMode(m) { bld.mode = m; history.replaceState(null, '', m === 'topic' ? '/practice/topic' : m === 'misc' ? '/practice/misc' : '/practice'); renderBuilder(); }
function renderBuilder(keep = {}) {
  const bySub = {}; bld.tops.forEach((t, idx) => (bySub[t.subject] ||= []).push({ ...t, idx }));
  const body = bld.mode === 'subject'
    ? (bld.subs.length ? bld.subs.map(s => `<div class="sub-row"><div class="nm"><b>${esc(s.subject)}</b><span class="muted small"> · ${s.count} available</span></div>
        <input type="number" inputmode="numeric" min="0" max="${s.count}" value="${keep['s:' + s.subject] ?? 0}" data-k="s:${esc(s.subject)}" data-s="${esc(s.subject)}" aria-label="Questions from ${esc(s.subject)}" oninput="sumPicks()"></div>`).join('')
      : '<p class="muted">No questions with saved answers yet.</p>')
    : (Object.keys(bySub).length ? Object.keys(bySub).sort((a, b) => ord(a) - ord(b)).map(sub => `<details class="sec" ${keep.open?.includes(sub) || Object.keys(bySub).length === 1 ? 'open' : ''} data-open="${esc(sub)}">
        <summary><b>${esc(sub)}</b><span class="muted small">${bySub[sub].reduce((a, t) => a + t.count, 0)} questions</span></summary>
        ${bySub[sub].map(t => `<div class="sub-row topic"><div class="nm"><b>${esc(t.topic || 'Untagged')}</b><span class="muted small"> · ${t.count} available</span></div>
          <input type="number" inputmode="numeric" min="0" max="${t.count}" value="${keep['t:' + t.idx] ?? 0}" data-k="t:${t.idx}" data-top="${t.idx}" aria-label="Questions from ${esc(t.topic || 'Untagged')}" oninput="sumPicks()">
          <button class="btn sm ghost" onclick="quickTopic(${t.idx})">Quick ${Math.min(10, t.count)}</button></div>`).join('')}</details>`).join('')
      : '<p class="muted">No questions with saved answers yet. Upload a PDF and choose its subject and topic.</p>');
  shell('builder', `<h1>Practice</h1>
    <div class="seg-ctl" role="tablist"><button role="tab" aria-selected="${bld.mode === 'subject'}" onclick="setMode('subject')">By subject</button>
      <button role="tab" aria-selected="${bld.mode === 'topic'}" onclick="setMode('topic')">By topic</button>
      <button role="tab" aria-selected="${bld.mode === 'misc'}" onclick="setMode('misc')">Miscellaneous</button></div>
    <div class="card"><h2>Papers</h2><p class="muted small">Leave all unticked to draw from every paper.</p>
      <div class="row">${bld.papers.map(p => `<label class="chip ${bld.sel.has(p.id) ? 'on' : ''}" style="font-weight:500;margin:0"><input type="checkbox" ${bld.sel.has(p.id) ? 'checked' : ''} onchange="togglePaper('${p.id}')">${esc(p.title)} (${p.n_questions})</label>`).join('') || '<span class="muted">No papers yet — upload one first.</span>'}</div></div>
    ${bld.mode === 'misc' ? miscCards() : `<div class="card"><h2>${bld.mode === 'subject' ? 'Questions per subject' : 'Questions per topic'}</h2>
      <div class="row" style="margin-bottom:.4rem">
        ${bld.mode === 'subject' ? `<button class="chip" onclick="fillPattern()">RRB pattern 30 / 30 / 10 / 10 / 20</button>` : `<button class="chip" onclick="fillEach(10)">10 from each topic</button>`}
        <button class="chip" onclick="fillAll()">Use everything</button><button class="chip" onclick="fillNone()">Clear</button></div>
      ${body}</div>
    <div class="card"><h2>Exam rules</h2>
      <div class="grid3">
        <div class="field"><label for="dur">Time (minutes)</label><input id="dur" type="number" inputmode="numeric" min="1" value="120" oninput="bld.durTouched = true; sumPicks(true)"></div>
        <div class="field"><label for="mk">Marks per correct answer</label><input id="mk" type="number" inputmode="decimal" min="0" step="any" value="1" oninput="sumPicks(true)"></div>
        <div class="field"><label for="neg">Negative marks per wrong answer</label><input id="neg" type="number" inputmode="decimal" min="0" step="any" value="0.3333"></div></div>
      <div class="row" style="margin-bottom:.8rem"><span class="muted small">Negative marking:</span>
        <button class="chip" onclick="$('#neg').value='0.3333'">1/3 (RRB)</button><button class="chip" onclick="$('#neg').value='0.25'">1/4</button>
        <button class="chip" onclick="$('#neg').value='0.5'">1/2</button><button class="chip" onclick="$('#neg').value='0'">None</button></div>
      <label class="row" style="font-weight:400"><input type="checkbox" id="shuf" checked> Pick questions at random</label></div>
    <div class="dock"><div class="grow"><b id="tot">0</b> questions · <b id="mins">0</b> min · <b id="maxm">0</b> marks</div>
      <button class="btn amber" onclick="startExam()">Start test</button></div>`}`);
  if (bld.mode !== 'misc') sumPicks();
}
async function togglePaper(id) {
  const keep = readPicks(); bld.sel.has(id) ? bld.sel.delete(id) : bld.sel.add(id);
  try { await loadSubs(); } catch (e) { return showError('builder', e, "go('builder')"); }
  renderBuilder(keep);
}
function readPicks() {
  const o = { open: [...document.querySelectorAll('details[data-open][open]')].map(d => d.dataset.open) };
  document.querySelectorAll('[data-k]').forEach(i => { o[i.dataset.k] = Math.max(0, Math.min(+i.max, Math.floor(+i.value) || 0)); });
  return o;
}
function total() { return [...document.querySelectorAll('[data-k]')].reduce((a, i) => a + (Math.max(0, Math.min(+i.max, Math.floor(+i.value) || 0))), 0); }
function sumPicks(noAuto) {
  const t = total();
  if (!noAuto && !bld.durTouched) $('#dur').value = Math.max(1, Math.round(t * 1.2)); // RRB: 120 min per 100 Q
  $('#tot').textContent = t; $('#mins').textContent = $('#dur').value || 0; $('#maxm').textContent = Math.round(t * (+$('#mk').value || 0) * 100) / 100;
}
function setPicks(fn) { document.querySelectorAll('[data-k]').forEach(i => { i.value = Math.min(+i.max, fn(i, +i.max)); }); sumPicks(); }
const fillPattern = () => setPicks(i => patternOf(i.dataset.s));
const fillEach = n => setPicks(() => n);
const fillAll = () => setPicks((i, m) => m);
const fillNone = () => setPicks(() => 0);

async function launch(body, dur, title, opts = {}) {
  try {
    const r = await post('/exam/start', body);
    ex = {
      questions: r.questions, answers: {}, marked: {}, visited: {}, cur: 0, marks_per_q: $('#mk') ? +$('#mk').value || 0 : 1, negative: opts.negative ?? ($('#neg') ? +$('#neg').value || 0 : 0.3333), flat: !!body.mix_all,
      duration_min: dur, endAt: Date.now() + dur * 60000, startedAt: Date.now(), pal: false,
      title: title || 'Practice test · ' + new Date().toLocaleDateString([], { day: 'numeric', month: 'short' }),
    };
    persist(); to('/exam');
  } catch (e) { toast(e.message, 5000); }
}
function startExam() {
  const shuffle = $('#shuf').checked, dur = Math.max(1, +$('#dur').value || 1), paper_ids = [...bld.sel];
  if (!total()) return toast('Pick at least one question');
  if (bld.mode === 'subject') {
    const picks = {}; document.querySelectorAll('[data-s]').forEach(i => { const n = Math.min(+i.max, Math.floor(+i.value) || 0); if (n > 0) picks[i.dataset.s] = n; });
    return launch({ picks, paper_ids, shuffle }, dur);
  }
  const topic_picks = [];
  document.querySelectorAll('[data-top]').forEach(i => { const t = bld.tops[+i.dataset.top], n = Math.min(+i.max, Math.floor(+i.value) || 0); if (n > 0) topic_picks.push({ subject: t.subject, topic: t.topic, n }); });
  const one = topic_picks.length === 1 ? (topic_picks[0].topic || 'Untagged') + ' practice' : 'Topic practice · ' + new Date().toLocaleDateString([], { day: 'numeric', month: 'short' });
  launch({ topic_picks, paper_ids, shuffle }, dur, one);
}
function quickTopic(idx) {
  const t = bld.tops[idx], n = Math.min(10, t.count);
  launch({ topic_picks: [{ subject: t.subject, topic: t.topic, n }], paper_ids: [...bld.sel], shuffle: true }, Math.max(5, Math.round(n * 1.2)), (t.topic || 'Untagged') + ' practice');
}

// ---------- miscellaneous tests ----------
function miscCards() {
  const tot = bld.subs.reduce((a, x) => a + x.count, 0);
  return `<div class="card"><h2>Miscellaneous test</h2>
    <p class="muted small">A random mix of questions from every topic, like the real paper. Choose all subjects, or mix just one subject.</p>
    ${tot ? `<div class="lcards"><button class="lcard" onclick="miscDialog('', true)"><b>All subjects</b><span>${plural(tot, 'question')} available</span><span class="muted small">Every subject and topic mixed</span></button>
      ${bld.subs.map((x, i) => `<button class="lcard" onclick="miscDialog(bld.subs[${i}].subject, true)"><b>${esc(x.subject)}</b><span>${plural(x.count, 'question')} available</span><span class="muted small">All topics of this subject mixed</span></button>`).join('')}</div>`
      : '<p class="muted">No questions with saved answers yet. Upload a PDF first.</p>'}</div>`;
}
async function miscDialog(subject = '', usePapers = false) {
  const paper_ids = usePapers ? [...bld.sel] : [];
  let avail;
  try {
    const r = await api('/subjects?paper_ids=' + paper_ids.join(','));
    avail = subject ? (r.subjects.find(x => x.subject === subject) || { count: 0 }).count : r.subjects.reduce((a, x) => a + x.count, 0);
  } catch (e) { return toast(e.message, 5000); }
  if (!avail) return toast('No questions with answers here yet');
  const sizes = [...new Set([10, 20, 30, 50, 100].filter(x => x < avail).concat([avail]))];
  let n = sizes.filter(x => x <= 20).pop() ?? sizes[0];
  const d = document.createElement('dialog'); d.className = 'misc';
  d.innerHTML = `<h2>Miscellaneous test</h2><p class="muted">${esc(subject || 'All subjects')} · ${plural(avail, 'question')} available</p>
    <label>Number of questions</label>
    <div class="row" style="margin-bottom:.8rem">${sizes.map(x => `<button class="chip" data-n="${x}">${x === avail && !([10, 20, 30, 50, 100].includes(x)) ? 'All ' + x : x}</button>`).join('')}</div>
    <label class="row" style="font-weight:400"><input type="checkbox" id="mneg" checked> Negative marking (−1/3 for a wrong answer)</label>
    <p class="muted small" id="mmeta" style="margin:.6rem 0 1rem"></p>
    <div class="row" style="justify-content:flex-end"><button class="btn ghost" id="mcancel">Cancel</button><button class="btn amber" id="mgo">Start test</button></div>`;
  const paint = () => {
    d.querySelectorAll('[data-n]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.n === n)));
    $('#mmeta', d).textContent = `${plural(n, 'question')} · ${Math.max(5, Math.round(n * 1.2))} minutes`;
  };
  d.querySelectorAll('[data-n]').forEach(b => b.onclick = () => { n = +b.dataset.n; paint(); });
  $('#mcancel', d).onclick = () => d.close();
  $('#mgo', d).onclick = () => {
    const neg = $('#mneg', d).checked ? 0.3333 : 0; d.close();
    launch(subject ? { picks: { [subject]: n }, paper_ids, shuffle: true } : { mix_all: n, paper_ids, shuffle: true },
      Math.max(5, Math.round(n * 1.2)), 'Miscellaneous · ' + (subject || 'All subjects'), { negative: neg });
  };
  d.addEventListener('close', () => d.remove());
  document.body.appendChild(d); paint(); d.showModal();
}

// ---------- exam ----------
function persist() { try { localStorage.setItem(KEY, JSON.stringify(ex)); } catch (e) { } }
function resume() { try { ex = JSON.parse(localStorage.getItem(KEY)); to('/exam'); } catch (e) { discard(); } }
function discard() { localStorage.removeItem(KEY); ex = null; to('/', true); }
let tstate = { status: 'submitting', msg: '', id: null }, autoBusy = false;
function flushTime(upTo = Date.now()) {
  if (!ex || !ex.lastId || !ex.lastAt) return;
  const dt = Math.min(Math.max((upTo - ex.lastAt) / 1000, 0), 240);   // ignore long idle gaps
  ex.times = ex.times || {}; ex.times[ex.lastId] = (ex.times[ex.lastId] || 0) + dt; ex.lastAt = upTo;
}
document.addEventListener('visibilitychange', () => {
  if (!ex || ex.locked) return;
  if (document.hidden) { flushTime(); ex.lastAt = null; persist(); } else ex.lastAt = Date.now();
});
function runExam() {
  clearInterval(timer);
  if (ex) ex.lastAt = Date.now();                                   // time spent away is not counted
  if (ex.locked || ex.endAt - Date.now() <= 0) return timeUp(); // time already over (e.g. page was reopened)
  renderExam(); timer = setInterval(tick, 1000); tick();
}
function tick() {
  if (!ex || ex.locked) return;
  const left = Math.round((ex.endAt - Date.now()) / 1000), b = $('#clock');
  if (b) { b.textContent = fmtTime(left); b.classList.toggle('low', left <= 300); }
  if (left <= 0) timeUp();
}
// Time is up: lock everything, submit automatically, then let the person open the result.
function timeUp() {
  clearInterval(timer);
  flushTime(Math.min(Date.now(), ex.endAt)); ex.lastId = null;
  ex.locked = true; ex.pal = false; persist();
  tstate = { status: 'submitting', msg: '', id: null };
  renderExam();
  autoSubmit();
}
async function autoSubmit() {
  if (autoBusy) return; autoBusy = true;
  tstate = { status: 'submitting', msg: '', id: null }; paintTimeDlg();
  try {
    const r = await post('/exam/submit', { question_ids: ex.questions.map(q => q.id), answers: ex.answers, time_taken: ex.duration_min * 60, title: ex.title, marks_per_q: ex.marks_per_q, negative: ex.negative, duration_min: ex.duration_min, times: ex.times || {} });
    localStorage.removeItem(KEY); tstate = { status: 'ready', msg: '', id: r.id };
  } catch (e) {
    if (e.message === 'Login required') { autoBusy = false; return; }
    tstate = { status: 'error', msg: e.message, id: null };
  }
  autoBusy = false; paintTimeDlg();
}
function openTimeDlg() {
  const d = $('#tdlg'); if (!d) return;
  d.addEventListener('cancel', e => e.preventDefault()); // Esc cannot close it
  if (!d.open) d.showModal();
  paintTimeDlg();
}
function paintTimeDlg() {
  const el = $('#tbody'); if (!el) return;
  const t = tstate;
  el.innerHTML = t.status === 'ready'
    ? `<p>Your answers have been submitted. You can no longer change anything.</p><div class="row" style="justify-content:flex-end"><button class="btn amber" onclick="showResult()">Show result</button></div>`
    : t.status === 'error'
      ? `<p>Your answers are safe on this device, but they could not be sent: ${esc(t.msg)}</p><div class="row" style="justify-content:flex-end"><button class="btn amber" onclick="autoSubmit()">Try again</button></div>`
      : `<p>Saving your answers…</p><div class="row" style="justify-content:flex-end"><button class="btn amber" disabled>Show result</button></div>`;
}
function showResult() { const id = tstate.id; ex = null; $('#tdlg')?.close(); to('/test/' + id, true); }
const qStatus = i => { const id = ex.questions[i].id, a = ex.answers[id] !== undefined, m = ex.marked[id]; return a && m ? 'am' : m ? 'mr' : a ? 'an' : ex.visited[id] ? 'na' : 'nv'; };
function renderExam() {
  const q = ex.questions[ex.cur]; ex.visited[q.id] = 1;
  if (!ex.locked) { flushTime(); ex.lastId = q.id; if (!ex.lastAt) ex.lastAt = Date.now(); }
  const subs = [...new Set(ex.questions.map(x => x.subject))], sel = ex.answers[q.id];
  const c = { an: 0, na: 0, nv: 0, mr: 0, am: 0 }; ex.questions.forEach((_, i) => c[qStatus(i)]++);
  const done = Object.keys(ex.answers).length, n = ex.questions.length, last = ex.cur === n - 1;
  app.innerHTML = `<div class="exam ${ex.locked ? 'locked' : ''}">
    <div class="exam-top">
      <div class="ttl"><span class="lamp"></span><span class="ttl-t">${esc(ex.title)}</span></div>
      <div class="prog"><small>${done} of ${n} answered</small><div class="track"><i style="width:${pct(done, n)}%"></i></div></div>
      <span class="board" id="clock" role="timer" aria-label="Time left">--:--</span>
      <button class="btn ghost pal-btn" onclick="togglePal()" aria-label="Question palette">${ic('grid')}<span>${done}/${n}</span></button>
      <button class="btn amber" onclick="askSubmit()">Submit</button>
    </div>
    <div class="exam-body">
      <section aria-label="Question">
        ${ex.failed ? `<div class="banner" role="alert">Could not reach the server. Your answers are safe on this device. <button class="btn sm" onclick="submitExam()">Try again</button></div>` : ''}
        ${subs.length > 1 && !ex.flat ? `<div class="tabs" role="tablist">${subs.map((s, si) => `<button class="tab" role="tab" aria-selected="${s === q.subject}" onclick="jumpSubject(${si})">${esc(s)}</button>`).join('')}</div>` : ''}
        <div class="card" id="qcard">
          <div class="qhead"><span>Question ${ex.cur + 1} of ${n}${q.topic ? ' · ' + esc(q.topic) : ''}</span><span>+${ex.marks_per_q} / −${+ex.negative.toFixed(2)}</span></div>
          <div class="qtext">${esc(q.text)}</div>
          ${q.image ? `<img class="qimg" src="${q.image}" alt="Figure for this question" onclick="zoomImg(this.src)">` : ''}
          ${q.options.map((o, k) => `<button class="opt ${sel === k ? 'sel' : ''}" onclick="choose(${k})" aria-pressed="${sel === k}"><span class="k">${L[k]}</span><span class="ot">${esc(o)}</span></button>`).join('')}
          <button class="linkbtn" onclick="clearAns()" ${sel === undefined ? 'disabled' : ''}>Clear response</button>
        </div>
        <div class="actions">
          <button class="btn ghost" onclick="nav(-1)" ${ex.cur === 0 ? 'disabled' : ''}>‹ <span class="long">Previous</span><span class="short">Prev</span></button>
          <button class="btn violet" onclick="markNext()"><span class="long">Mark for review</span><span class="short">Mark</span></button>
          <button class="btn green" onclick="${last ? 'askSubmit()' : 'nav(1)'}">${last ? 'Finish' : 'Save &amp; next ›'}</button>
        </div>
      </section>
      <aside class="pal ${ex.pal ? 'open' : ''}" aria-label="Question palette"><div class="card">
        <div class="pal-head"><b>Questions</b><button class="btn sm ghost" onclick="togglePal()">Close</button></div>
        <div class="legend"><span><i style="background:var(--green)">${c.an + c.am}</i>Answered</span><span><i style="background:var(--red)">${c.na}</i>Not answered</span>
          <span><i class="nv">${c.nv}</i>Not visited</span><span><i style="background:var(--violet)">${c.mr + c.am}</i>For review</span></div>
        <div class="palette">${ex.questions.map((x, i) => (ex.flat || x.subject === q.subject) ? `<button class="pn ${qStatus(i)} ${i === ex.cur ? 'cur' : ''}" onclick="goTo(${i})" aria-label="Question ${i + 1}">${i + 1}</button>` : '').join('')}</div>
        <p class="muted small keys" style="margin:.8rem 0 0">Keys: A–D choose · N next · P previous</p></div></aside>
    </div>
    ${ex.pal ? '<div class="scrim" onclick="togglePal()"></div>' : ''}
    <dialog id="dlg"><h2>Submit this test?</h2>
      <div class="tiles"><div class="tile"><b>${done}</b>answered</div><div class="tile"><b>${n - done}</b>not answered</div>
        <div class="tile"><b>${Object.keys(ex.marked).length}</b>marked for review</div><div class="tile"><b id="dleft">–</b>time left</div></div>
      <div class="row" style="justify-content:flex-end"><button class="btn ghost" onclick="$('#dlg').close()">Keep working</button>
        <button class="btn amber" onclick="$('#dlg').close(); submitExam()">Submit test</button></div></dialog>
    <dialog id="tdlg"><h2>Time is up</h2><div id="tbody"></div></dialog>
  </div>`;
  tick(); persist(); bindSwipe(); if (ex.locked) openTimeDlg();
}
function bindSwipe() {
  const el = $('#qcard'); if (!el) return; let x0 = 0, y0 = 0;
  el.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  el.addEventListener('touchend', e => { const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; if (Math.abs(dx) > 70 && Math.abs(dy) < 45) nav(dx < 0 ? 1 : -1); }, { passive: true });
}
function togglePal() { if (ex.locked) return; ex.pal = !ex.pal; renderExam(); }
function askSubmit() { if (ex.locked) return; $('#dleft').textContent = fmtTime((ex.endAt - Date.now()) / 1000); $('#dlg').showModal(); }
function choose(k) { if (ex.locked) return; ex.answers[ex.questions[ex.cur].id] = k; renderExam(); }
function clearAns() { if (ex.locked) return; delete ex.answers[ex.questions[ex.cur].id]; renderExam(); }
function nav(d) { if (ex.locked) return; ex.cur = Math.max(0, Math.min(ex.questions.length - 1, ex.cur + d)); ex.pal = false; renderExam(); window.scrollTo(0, 0); }
function goTo(i) { if (ex.locked) return; ex.cur = i; ex.pal = false; renderExam(); window.scrollTo(0, 0); }
function markNext() { if (ex.locked) return; ex.marked[ex.questions[ex.cur].id] = 1; nav(1); }
function jumpSubject(si) { if (ex.locked) return; const s = [...new Set(ex.questions.map(q => q.subject))][si], i = ex.questions.findIndex(q => q.subject === s); if (i >= 0) goTo(i); }
document.addEventListener('keydown', e => {
  if (!ex || ex.locked || !$('#clock') || $('#dlg')?.open || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  if (k.length === 1 && 'abcd'.includes(k)) choose('abcd'.indexOf(k)); else if (k === 'n') nav(1); else if (k === 'p') nav(-1);
});
async function submitExam() {
  if (ex.locked) return;
  clearInterval(timer); flushTime();
  const used = Math.min(ex.duration_min * 60, Math.round((Date.now() - ex.startedAt) / 1000));
  try {
    const r = await post('/exam/submit', { question_ids: ex.questions.map(q => q.id), answers: ex.answers, time_taken: used, title: ex.title, marks_per_q: ex.marks_per_q, negative: ex.negative, duration_min: ex.duration_min, times: ex.times || {} });
    localStorage.removeItem(KEY); ex = null; to('/test/' + r.id, true);
  } catch (e) { if (e.message === 'Login required') return; ex.failed = true; renderExam(); clearInterval(timer); }
}

// ---------- result & review ----------
const openAttempt = id => to('/test/' + id);
async function showAttempt(id, review) {
  if (!cur || cur.id !== id) {
    shell('home', '<p class="muted">Loading result…</p>');
    try { cur = await api('/attempts/' + id); } catch (e) { return showError('home', e, "go('home')"); }
  }
  review ? renderReview(review) : renderResult();
}
function renderResult() {
  const a = cur, p = pct(+a.score, +a.max_score), C = 2 * Math.PI * 52;
  shell('home', `<h1>${esc(a.title)}</h1>
    <div class="card"><div class="row res-top">
      <div class="ring"><svg viewBox="0 0 120 120"><circle class="bg" cx="60" cy="60" r="52"/><circle class="fg ${p >= CUTOFF ? 'pass' : ''}" cx="60" cy="60" r="52" stroke-dasharray="${C * Math.max(0, Math.min(100, p)) / 100} ${C}"/></svg>
        <div><b>${p}%</b><span class="muted small">${a.score} / ${a.max_score}</span></div></div>
      <div class="grow">
        <div class="row nums">
          <div><b style="color:var(--green)">${a.correct}</b><div class="muted small">correct</div></div>
          <div><b style="color:var(--red)">${a.wrong}</b><div class="muted small">wrong</div></div>
          <div><b>${a.skipped}</b><div class="muted small">skipped</div></div>
          <div><b>${pct(a.correct, a.correct + a.wrong)}%</b><div class="muted small">accuracy</div></div></div>
        <p class="muted small" style="margin:.8rem 0 0">${fmtTime(a.time_taken)} of ${a.config.duration_min} min · +${a.config.marks_per_q} / −${+(+a.config.negative).toFixed(2)} per question · ${p >= CUTOFF ? 'above' : 'below'} the ${CUTOFF}% UR cut-off</p></div></div></div>
    <div class="card"><h2>By subject</h2>${Object.entries(a.per_subject).map(([s, v]) => `<div class="srow"><div class="row"><b>${esc(s)}</b>
      <span class="muted">${v.correct} right · ${v.wrong} wrong · ${v.skipped} skipped · <b style="color:var(--ink)">${v.score}/${v.total * a.config.marks_per_q}</b></span></div>
      <div class="seg" title="correct / wrong / skipped"><i class="c" style="width:${pct(v.correct, v.total)}%"></i><i class="w" style="width:${pct(v.wrong, v.total)}%"></i><i class="s" style="width:${pct(v.skipped, v.total)}%"></i></div></div>`).join('')}</div>
    ${topicTable(a)}
    ${aiCard(a)}
    <div class="row"><button class="btn" onclick="to('/test/${a.id}/review/all')">Review answers</button><button class="btn ghost" onclick="to('/test/${a.id}/review/wrong')">Only wrong</button><button class="btn ghost" onclick="go('builder')">Take another test</button></div>`);
}
function topicTable(a) {
  const g = {}, target = a.config.duration_min ? a.config.duration_min * 60 / Math.max(a.total, 1) : 72;
  a.questions.forEach(q => {
    const k = q.topic || q.subject, o = g[k] || (g[k] = { c: 0, w: 0, s: 0, t: 0, tn: 0 });
    q.chosen === null ? o.s++ : q.chosen === q.answer ? o.c++ : o.w++;
    if (q.time) { o.t += q.time; o.tn++; }
  });
  const rows = Object.entries(g).sort((x, y) => (y[1].w + y[1].s) / (y[1].c + y[1].w + y[1].s) - (x[1].w + x[1].s) / (x[1].c + x[1].w + x[1].s));
  if (!rows.length) return '';
  return `<div class="card"><h2>By topic <span class="muted small" style="font-weight:400">· weakest first</span></h2>
    ${rows.map(([k, o]) => { const n = o.c + o.w + o.s, avg = o.tn ? Math.round(o.t / o.tn) : null, slow = avg && avg > target * 1.4;
      return `<div class="srow"><div class="row"><b>${esc(k)}</b><span class="muted">${o.c}/${n} right${avg ? ` · ${avg}s avg${slow ? ' <span class="badge bad">slow</span>' : ''}` : ''}</span></div>
      <div class="seg"><i class="c" style="width:${pct(o.c, n)}%"></i><i class="w" style="width:${pct(o.w, n)}%"></i><i class="s" style="width:${pct(o.s, n)}%"></i></div></div>`; }).join('')}
    ${a.questions.some(q => q.time) ? `<p class="muted small" style="margin:.7rem 0 0">About ${Math.round(target)}s per question is available in the real exam.</p>` : ''}</div>`;
}
// ---------- optional AI coach for one finished test (runs only when the button is tapped) ----------
const mistakeIds = a => a.questions.filter(q => q.chosen !== q.answer && !q.image).map(q => q.id);   // wrong or skipped, no graph
function aiCard(a) {
  const ai = a.ai || {}, an = ai.analysis, exps = ai.explanations || {};
  const all = mistakeIds(a), todo = all.filter(id => !exps[id]);
  if (!AI && !an) return `<div class="card"><h2>AI coach <span class="badge warn">optional</span></h2>
    <p class="muted small" style="margin:0">Turn on AI to get a personal analysis of each test: time management, strong and weak concepts, and explanations of your mistakes. Add a free GROQ_API_KEY on the server.</p></div>`;
  const expBtn = !AI || !all.length ? '' : todo.length
    ? `<button class="btn ghost" onclick="runAiExplain()">Explain my mistakes (${todo.length})</button>`
    : `<button class="btn ghost" onclick="to('/test/${a.id}/review/wrong')">See AI explanations</button>`;
  if (!an) return `<div class="card" id="aiCard"><h2>AI coach <span class="badge good">optional</span></h2>
    <p class="muted">Get a personal read of this test: how you used your time, which concepts are strong or weak, and a short study plan. Nothing runs unless you tap a button.</p>
    <div id="aiMsg"></div><div class="row"><button class="btn amber" onclick="runAiAnalysis()">Analyse this test with AI</button>${expBtn}</div></div>`;
  const tag = (x, kind, extra) => `<div class="aitag ${kind}"><b>${esc(x.topic)}</b><span>${esc(x.evidence)}</span>${extra ? `<span class="fix">${esc(extra)}</span>` : ''}</div>`;
  return `<div class="card" id="aiCard"><div class="row"><h2 class="grow" style="margin:0">AI analysis</h2><span class="muted small">${an.created_at ? fmtDate(an.created_at) : ''}</span></div>
    <p style="margin:.7rem 0">${esc(an.summary)}</p>
    ${an.time_management.length ? `<h3>Time management</h3><ul class="why">${an.time_management.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    ${an.strong.length ? `<h3>Strong concepts</h3>${an.strong.map(x => tag(x, 'good')).join('')}` : ''}
    ${an.weak.length ? `<h3>Weak concepts</h3>${an.weak.map(x => tag(x, 'bad', x.fix ? 'Fix: ' + x.fix : '')).join('')}` : ''}
    ${an.plan.length ? `<h3>Your next steps</h3><ol class="why">${an.plan.map(t => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}
    <p class="muted small">AI-generated guidance based on this test's results. Use it as a guide, not a verdict.</p>
    <div id="aiMsg"></div><div class="row">${AI ? '<button class="btn sm ghost" onclick="runAiAnalysis()">Re-run analysis</button>' : ''}${expBtn}</div></div>`;
}
function aiMsg(msg, kind = '') { const m = $('#aiMsg'); if (m) m.innerHTML = msg ? `<div class="banner ${kind}" role="status">${esc(msg)}</div>` : ''; }
const aiBusy = on => document.querySelectorAll('#aiCard button').forEach(b => { b.disabled = on; });
async function runAiAnalysis() {
  const id = cur.id; aiBusy(true); aiMsg('AI is analysing this test…', 'info');
  try { const r = await post(`/attempts/${id}/ai/analysis`, {}); cur.ai = { ...(cur.ai || {}), analysis: r }; renderResult(); }
  catch (e) { aiMsg(e.message); aiBusy(false); }
}
async function runAiExplain() {
  const id = cur.id, have = (cur.ai && cur.ai.explanations) || {}, todo = mistakeIds(cur).filter(q => !have[q]);
  aiBusy(true); let n = 0;
  try {
    for (let s = 0; s < todo.length; s += 5) {
      aiMsg(`AI is explaining your mistakes ${s + 1}–${Math.min(s + 5, todo.length)} of ${todo.length}…`, 'info');
      const r = await post(`/attempts/${id}/ai/explain`, { question_ids: todo.slice(s, s + 5) });
      cur.ai = { ...(cur.ai || {}), explanations: { ...((cur.ai && cur.ai.explanations) || {}), ...r.explanations } }; n += Object.keys(r.explanations).length;
    }
    renderResult(); toast(`Explained ${n} question${n === 1 ? '' : 's'} - open Review to read them`, 4500);
  } catch (e) { aiMsg(e.message + (n ? ` (${n} already saved)` : '')); aiBusy(false); }
}
async function aiExplainOne(qid) {
  try {
    const r = await post(`/attempts/${cur.id}/ai/explain`, { question_ids: [qid] });
    cur.ai = { ...(cur.ai || {}), explanations: { ...((cur.ai && cur.ai.explanations) || {}), ...r.explanations } };
    if (!r.explanations[qid]) toast('The AI could not explain this one');
    renderReview(cur.rf || 'all');
  } catch (e) { toast(e.message, 5000); }
}
function aiExpl(q) {
  const t = cur.ai && cur.ai.explanations && cur.ai.explanations[q.id];
  if (t) return `<div class="expl aiexp"><b>AI explanation</b> <span class="muted small">(AI-generated, check it)</span><br>${esc(t)}</div>`;
  if (AI && q.chosen !== q.answer && !q.image) return `<button class="btn sm ghost" style="margin-top:.6rem" onclick="aiExplainOne('${q.id}')">AI: explain this</button>`;
  return '';
}
function renderReview(f) {
  cur.rf = f;
  const items = cur.questions.map((q, i) => ({ q, i })).filter(({ q }) => f === 'all' || (f === 'wrong' && q.chosen !== null && q.chosen !== q.answer) || (f === 'skipped' && q.chosen === null));
  shell('home', `<div class="row" style="margin-bottom:1rem"><button class="btn ghost" onclick="to('/test/${cur.id}')">Back to result</button>
    ${['all', 'wrong', 'skipped'].map(x => `<button class="chip" aria-pressed="${x === f}" onclick="to('/test/${cur.id}/review/${x}')">${x[0].toUpperCase() + x.slice(1)}</button>`).join('')}</div>
    ${items.length ? items.map(({ q, i }) => `<div class="card rv ${q.chosen === null ? '' : q.chosen === q.answer ? 'ok' : 'no'}">
      <div class="qhead"><span>Q${i + 1} · ${esc(q.topic || q.subject)}${q.time ? ' · ' + Math.round(q.time) + 's' : ''}</span><span>${q.chosen === null ? 'Skipped' : q.chosen === q.answer ? 'Correct' : 'Wrong'}</span></div>
      <div class="qtext">${esc(q.text)}</div>
      ${q.image ? `<img class="qimg" src="${q.image}" alt="Figure for this question" onclick="zoomImg(this.src)">` : ''}
      ${q.options.map((o, k) => `<div class="ro ${k === q.answer ? 'right' : k === q.chosen ? 'wrongc' : ''}"><b>${L[k]}.</b> ${esc(o)}${k === q.answer ? ' ✓' : ''}${k === q.chosen && k !== q.answer ? ' (your answer)' : ''}</div>`).join('')}
      ${q.explanation ? `<div class="expl"><b>Solution:</b> ${esc(q.explanation)}</div>` : ''}${aiExpl(q)}</div>`).join('') : '<p class="muted">Nothing to show here.</p>'}`);
}

// ---------- boot ----------
async function start() {
  try {
    const m = await fetch('/api/me', { credentials: 'same-origin' }).then(r => r.json());
    if (m.auth_required && !m.authed) return showLogin();
    AI = !!m.ai;
    SYL = await api('/syllabus');
  } catch (e) { /* offline: pages that need the syllabus will retry */ }
  if (localStorage.getItem(KEY)) { try { ex = JSON.parse(localStorage.getItem(KEY)); } catch (e) { ex = null; } if (ex && ex.endAt) { history.replaceState(null, '', '/exam'); return runExam(); } }
  route();
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { });
start();
