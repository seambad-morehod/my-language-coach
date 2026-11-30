'use strict';
/* My Language Coach — frontend only. Data in localStorage; no AI/voice/backend yet. */

const GOAL = 600; // 10 minutes in seconds
const KEY = 'mlc.sessions.v1';
const ACTIVE_KEY = 'mlc.active.v1';
const LANGS = {
  en: { name: 'English', full: 'English (US)',
    lines: ['Hi! How was your day today?', 'Tell me about something you enjoyed recently.',
      'What are your plans for the weekend?', 'Describe your favourite place in your city.',
      'If you could travel anywhere, where would you go?'] },
  lv: { name: 'Latviešu', full: 'Latvian',
    lines: ['Sveiki! Kā tev šodien klājas?', 'Pastāsti man par savu dienu.',
      'Ko tu plāno darīt nedēļas nogalē?', 'Kāds ir tavs mīļākais ēdiens?',
      'Kur tu vislabprātāk ceļotu?'] }
};
const FLAGS = {
  en: `<svg viewBox="0 0 190 100" preserveAspectRatio="none"><rect width="190" height="100" fill="#b22234"/>${
    [1,3,5,7,9,11].map(i => `<rect y="${i*100/13}" width="190" height="${100/13}" fill="#fff"/>`).join('')
  }<rect width="76" height="${700/13}" fill="#3c3b6e"/>${
    Array.from({length:5},(_,r)=>Array.from({length:6},(_,c)=>`<circle cx="${6.3+c*12.6}" cy="${5.4+r*10.8}" r="2.2" fill="#fff"/>`).join('')).join('')
  }</svg>`,
  lv: `<svg viewBox="0 0 20 10" preserveAspectRatio="none"><rect width="20" height="10" fill="#9e3039"/><rect y="4" width="20" height="2" fill="#fff"/></svg>`
};

const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);

/* ---------- storage ---------- */
function load() {
  try { const v = JSON.parse(localStorage.getItem(KEY)); if (Array.isArray(v)) return v; } catch {}
  const seeded = mockSessions(); save(seeded); return seeded;
}
function save(list) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch {} }
function mockSessions() {
  // Mock history over the last ~3 weeks so the stats screen has content.
  const out = [], now = new Date();
  const plan = [[1,'en',642],[1,'lv',488],[2,'en',731],[4,'lv',603],[5,'en',415],[6,'lv',812],
                [8,'en',600],[9,'lv',356],[11,'en',905],[13,'lv',620],[15,'en',540],[18,'lv',700],[20,'en',610]];
  for (const [ago, lang, dur] of plan) {
    const d = new Date(now); d.setDate(d.getDate() - ago); d.setHours(19 + (ago % 3), (ago * 7) % 60, 0, 0);
    out.push({ id: 'm' + ago + lang, lang, start: d.getTime(), duration: dur, mock: true });
  }
  return out.sort((a, b) => b.start - a.start);
}
let sessions = load();

/* ---------- spoken words (user only; from Gemini Live input transcription) ----------
   One record per conversation: { id, lang, start, words, uniq:[lower-case words] }.
   Updated after every recognised user utterance, so nothing is lost on reload, and
   each transcription message is counted exactly once. Gemini's own words are never used. */
const WORDS_KEY = 'mlc.words.v1';
function loadWords() { try { const v = JSON.parse(localStorage.getItem(WORDS_KEY)); if (Array.isArray(v)) return v; } catch {} return []; }
function saveWords() { try { localStorage.setItem(WORDS_KEY, JSON.stringify(wordLog)); } catch {} }
let wordLog = loadWords();
const WORD_RE = /[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu;
const tokenize = text => (String(text).normalize('NFC').match(WORD_RE) || []).map(w => w.toLowerCase().replace(/’/g, "'"));
function addUserSpeech(text) {
  const words = tokenize(text);
  if (!words.length || !conv.running) return;
  const id = 'w' + conv.start;
  let rec = wordLog.find(r => r.id === id);
  if (!rec) { rec = { id, lang: conv.lang, start: conv.start, words: 0, uniq: [] }; wordLog.unshift(rec); }
  rec.words += words.length;
  const set = new Set(rec.uniq); words.forEach(w => set.add(w)); rec.uniq = [...set];
  saveWords();
}

/* ---------- helpers ---------- */
const pad = n => String(n).padStart(2, '0');
const mmss = s => `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
const hm = s => { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h ${pad(m)}m` : `${m}m`; };
const dayKey = t => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
const sum = (arr) => arr.reduce((a, s) => a + s.duration, 0);
function toast(msg, ok) {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('ok', !!ok); t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2200);
}
$$('[data-flag]').forEach(el => el.innerHTML = FLAGS[el.dataset.flag]);
const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

/* ---------- visual: 10-minute dial (60 ticks) and voice wave ---------- */
const DIAL_TICKS = 60;
(function buildDial() {
  let s = '';
  for (let i = 0; i < DIAL_TICKS; i++) s += `<line x1="150" y1="6" x2="150" y2="${i % 5 ? 16 : 22}" stroke-width="${i % 5 ? 2 : 3}" transform="rotate(${i * 6} 150 150)"/>`;
  $('#dial').innerHTML = s;
  $('#waves').innerHTML = [10,18,30,44,56,40,26,48,34,20,12,24,38,52,30,16,9]
    .map((h, i) => `<i style="--h:${h}px;animation-delay:${(i * 0.07).toFixed(2)}s"></i>`).join('');
})();
function tickColor(i, n) {               // blue → violet along the elapsed part of the dial
  const k = n > 1 ? i / (n - 1) : 0, a = [78, 140, 255], b = [167, 139, 250];
  return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * k)).join(',')})`;
}
function setDial(fraction, done) {
  const lines = $('#dial').children, lit = done ? DIAL_TICKS : Math.round(fraction * DIAL_TICKS);
  for (let i = 0; i < DIAL_TICKS; i++) lines[i].style.stroke = i < lit ? (done ? 'var(--green)' : tickColor(i, DIAL_TICKS)) : '';
}

/* ---------- navigation ---------- */
let current = 'home';
function go(id) {
  if (id === current) return;
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.go === id));
  if (id !== 'conversation') $('#tabbar').dataset.active = id;
  $('#tabbar').classList.toggle('hide', id === 'conversation');
  current = id;
  if (id === 'home') renderHome();
  if (id === 'stats') renderStats();
  if (id !== 'conversation') history.replaceState(null, '', '#' + id);
  else history.pushState(null, '', '#conversation');
}
$$('.tab').forEach(t => t.addEventListener('click', () => go(t.dataset.go)));
$$('.lang-card').forEach(c => c.addEventListener('click', () => openConversation(c.dataset.lang)));
$('#conv-back').addEventListener('click', leaveConversation);
window.addEventListener('popstate', () => { if (current === 'conversation') leaveConversation(true); });

/* ---------- conversation ---------- */
let conv = { lang: 'en', running: false, start: 0, tick: null, mic: false, lineIdx: 0, lineTimer: null };

function openConversation(lang) {
  conv.lang = lang;
  $('#conv-flag').innerHTML = FLAGS[lang];
  $('#conv-name').textContent = LANGS[lang].full;
  if (!conv.running) resetConvUI();
  go('conversation');
}
function leaveConversation(fromPop) {
  if (conv.running) {
    if (fromPop === true) history.pushState(null, '', '#conversation');
    return askEnd();
  }
  if (fromPop !== true && location.hash === '#conversation') history.back();
  go('home');
}
function resetConvUI() {
  $('#timer').textContent = '10:00'; $('#timer').classList.remove('over');
  $('#timer-label').textContent = 'Session goal'; $('#timer-sub').textContent = '10 minute target';
  setDial(0, false);
  setStatus('Ready', '');
  $('#coach-line').innerHTML = 'Tap <b>Start Conversation</b> when you\'re ready.';
  $('#btn-start').classList.remove('hidden'); $('#btn-end').classList.add('hidden');
  $('#mic').disabled = true; setMic(false);
}
function setStatus(text, cls) { const p = $('#conv-status'); p.textContent = text; p.className = 'status-pill ' + cls; }

function startConversation(resumeStart) {
  conv.running = true;
  conv.start = resumeStart || Date.now();
  try { localStorage.setItem(ACTIVE_KEY, JSON.stringify({ lang: conv.lang, start: conv.start })); } catch {}
  $('#btn-start').classList.add('hidden'); $('#btn-end').classList.remove('hidden');
  $('#mic').disabled = false; setMic(true);
  update(); conv.tick = setInterval(update, 250);
  if (Live.enabled() && !resumeStart) beginLive();
  else if (Live.enabled()) { setMic(false); $('#coach-line').textContent = 'Session resumed — tap the microphone to reconnect.'; }
  else startMockLines();
  requestWakeLock();
}
function startMockLines() {
  clearInterval(conv.lineTimer);
  conv.lineIdx = 0; showLine();
  conv.lineTimer = setInterval(() => { if (conv.mic) showLine(); }, 9000);
}

/* ---------- Gemini Live (voice) ---------- */
async function beginLive() {
  if (!Live.getPass()) return askPassphrase();
  conv.live = 'connecting';
  $('#coach-line').textContent = 'Connecting to your coach…';
  try {
    await Live.start(conv.lang, {
      status: st => {
        conv.live = st;
        if (st === 'live') { $('#coach-line').textContent = conv.lang === 'lv' ? 'Sāc runāt — es klausos.' : 'Start speaking — I\'m listening.'; setMic(conv.mic); }
        if (st === 'reconnecting') $('#mic-hint').textContent = 'Reconnecting…';
      },
      coach: text => { $('#coach-line').textContent = text; },
      user: text => addUserSpeech(text),
      speaking: on => $('#waves').classList.toggle('on', on || conv.mic),
      error: msg => liveFailed(msg)
    });
    Live.setMuted(!conv.mic);
  } catch (e) { liveFailed(e); }
}
function liveFailed(e) {
  conv.live = null;
  if (!conv.running) return;
  const code = e?.status || '';
  const msg = code === 401 ? 'Wrong passphrase' : code === 429 ? 'Free-tier limit reached — try later'
    : e?.name === 'NotAllowedError' ? 'Microphone permission denied' : 'Voice coach unavailable';
  if (code === 401) Live.setPass('');
  toast(msg + ' · timer keeps running');
  setMic(false);
  $('#coach-line').textContent = 'Voice coach offline. Tap the microphone to retry.';
}
function askPassphrase() {
  $('#pass-input').value = '';
  $('#pass').classList.remove('hidden');
  setTimeout(() => $('#pass-input').focus(), 50);
}
$('#pass-save').addEventListener('click', () => {
  const v = $('#pass-input').value.trim();
  if (!v) return;
  Live.setPass(v); $('#pass').classList.add('hidden');
  if (conv.running) beginLive();
});
$('#pass-cancel').addEventListener('click', () => {
  $('#pass').classList.add('hidden');
  if (conv.running) { toast('Demo mode · no voice coach'); startMockLines(); }
});

function elapsed() { return Math.floor((Date.now() - conv.start) / 1000); }
function update() {
  const e = elapsed(), timer = $('#timer');
  if (e < GOAL) {
    timer.textContent = mmss(GOAL - e);
    setDial(e / GOAL, false);
    $('#timer-sub').textContent = `${mmss(e)} spoken`;
    setStatus(conv.mic ? 'Live' : 'Paused', conv.mic ? 'live' : '');
  } else {
    if (!timer.classList.contains('over')) { timer.classList.add('over'); toast('10 minutes reached — keep going!'); navigator.vibrate?.(60); }
    timer.textContent = '+' + mmss(e - GOAL);
    $('#timer-label').textContent = 'Goal complete';
    $('#timer-sub').textContent = `${mmss(e)} total`;
    setDial(1, true);   // whole dial turns green once the goal is reached
    setStatus('Overtime', 'over');
  }
}
function showLine() {
  const lines = LANGS[conv.lang].lines, el = $('#coach-line');
  el.style.opacity = 0;
  setTimeout(() => { el.textContent = lines[conv.lineIdx++ % lines.length]; el.style.opacity = 1; }, 250);
}
function setMic(on) {
  conv.mic = on;
  if (Live.active()) Live.setMuted(!on);
  $('#mic').classList.toggle('on', on); $('#waves').classList.toggle('on', on);
  $('#mic-hint').textContent = !conv.running ? 'Microphone off' : on ? 'Listening… tap to mute' : 'Muted — tap to speak';
}
$('#mic').addEventListener('click', () => {
  if (!conv.running) return;
  if (Live.enabled() && !Live.active() && !conv.lineTimer) { setMic(true); beginLive(); return; }
  setMic(!conv.mic); update();
});
$('#btn-start').addEventListener('click', () => startConversation());
$('#btn-end').addEventListener('click', askEnd);

function askEnd() {
  const e = elapsed();
  $('#confirm-time').textContent = mmss(e);
  $('#confirm-goal').classList.toggle('hidden', e < GOAL);
  $('#confirm-text').textContent = e < 60
    ? `Only ${e}s so far. Sessions under a minute aren't saved.`
    : `You've spoken for ${mmss(e)}. This session will be saved to your statistics.`;
  $('#confirm').classList.remove('hidden');
}
$('#confirm-no').addEventListener('click', () => $('#confirm').classList.add('hidden'));
$('#confirm').addEventListener('click', e => { if (e.target.id === 'confirm') $('#confirm').classList.add('hidden'); });
$('#confirm-yes').addEventListener('click', () => {
  $('#confirm').classList.add('hidden');
  const dur = elapsed();
  clearInterval(conv.tick); clearInterval(conv.lineTimer); conv.lineTimer = null;
  Live.stop(); conv.live = null;
  conv.running = false;
  try { localStorage.removeItem(ACTIVE_KEY); } catch {}
  releaseWakeLock();
  if (dur >= 60) {
    sessions.unshift({ id: 's' + conv.start, lang: conv.lang, start: conv.start, duration: dur });
    save(sessions); toast(`Saved · ${mmss(dur)} of ${LANGS[conv.lang].name}`, true);
  } else toast('Session too short — not saved');
  resetConvUI();
  if (location.hash === '#conversation') history.back();
  go('home');
});

/* Keep screen awake during a session */
let wakeLock = null;
async function requestWakeLock() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
function releaseWakeLock() { wakeLock?.release?.(); wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden && conv.running) { requestWakeLock(); update(); } });

/* ---------- home ---------- */
function streak() {
  const days = new Set(sessions.map(s => dayKey(s.start)));
  const d = new Date(); let n = 0;
  if (!days.has(dayKey(d))) d.setDate(d.getDate() - 1);
  while (days.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function renderHome() {
  const h = new Date().getHours();
  $('#greeting').textContent = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  $('#today-date').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  const today = dayKey(Date.now());
  for (const l of ['en', 'lv']) {
    const m = Math.round(sum(sessions.filter(s => s.lang === l && dayKey(s.start) === today)) / 60);
    const chip = $(`[data-today="${l}"]`); chip.textContent = `${m} min today`; chip.classList.toggle('on', m > 0);
  }
  // this week (Mon–Sun): minutes per day; today in blue, past days with practice in violet
  const mon = new Date(); mon.setHours(0, 0, 0, 0); mon.setDate(mon.getDate() - (mon.getDay() + 6) % 7);
  const mins = Array.from({ length: 7 }, (_, i) => { const d = new Date(mon); d.setDate(mon.getDate() + i);
    return sum(sessions.filter(s => dayKey(s.start) === dayKey(d))) / 60; });
  const max = Math.max(10, ...mins), todayIdx = (new Date().getDay() + 6) % 7;
  $('#week-bars').innerHTML = mins.map((m, i) =>
    `<i class="${i === todayIdx ? 'today' : m > 0 ? 'done' : ''}" data-d="${'MTWTFSS'[i]}" style="height:${Math.max(8, Math.round(m / max * 100))}%"></i>`).join('');
  $('#sum-streak').textContent = streak();
  $('#sum-week').textContent = Math.round(sum(sessions.filter(s => s.start > Date.now() - 7 * 864e5)) / 60);
  $('#sum-count').textContent = sessions.length;
}

/* ---------- stats ---------- */
let calMonth = new Date(); calMonth.setDate(1);
$('#cal-prev').addEventListener('click', () => { calMonth.setMonth(calMonth.getMonth() - 1); renderCalendar(); });
$('#cal-next').addEventListener('click', () => { calMonth.setMonth(calMonth.getMonth() + 1); renderCalendar(); });

function renderStats() {
  const en = sum(sessions.filter(s => s.lang === 'en')), lv = sum(sessions.filter(s => s.lang === 'lv')), tot = en + lv;
  $('#st-total').textContent = Math.round(tot / 60);
  $('#st-total-sub').textContent = tot ? `${hm(tot)} across ${sessions.length} session${sessions.length === 1 ? '' : 's'}` : 'Start your first conversation';
  $('#st-en').textContent = hm(en); $('#st-lv').textContent = hm(lv);
  $('#bar-en').style.width = tot ? (en / tot * 100) + '%' : '0';
  $('#bar-lv').style.width = tot ? (lv / tot * 100) + '%' : '0';
  renderWords(); renderCalendar(); renderHistory();
}
/* words: period filter (today / this week Mon–Sun / this month / all time) */
let wordPeriod = 'all';
function periodStart(p) {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  if (p === 'week') d.setDate(d.getDate() - (d.getDay() + 6) % 7);
  if (p === 'month') d.setDate(1);
  return p === 'all' ? 0 : d.getTime();
}
function renderWords() {
  const from = periodStart(wordPeriod);
  for (const l of ['en', 'lv']) {
    const recs = wordLog.filter(r => r.lang === l && r.start >= from);
    const uniq = new Set(); let total = 0;
    recs.forEach(r => { total += r.words; r.uniq.forEach(w => uniq.add(w)); });
    $(`#w-${l}-total`).textContent = total.toLocaleString('en-US');
    $(`#w-${l}-uniq`).textContent = uniq.size.toLocaleString('en-US');
  }
  $('#word-period').dataset.active = wordPeriod;
  $$('#word-period .seg-btn').forEach(b => { const on = b.dataset.p === wordPeriod; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
}
$$('#word-period .seg-btn').forEach(b => b.addEventListener('click', () => { wordPeriod = b.dataset.p; renderWords(); }));

let selDay = null;   // dayKey of the selected calendar date
function renderCalendar() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('#cal-title').textContent = calMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const byDay = {};
  sessions.forEach(s => { const k = dayKey(s.start); (byDay[k] ||= { dur: 0, goal: false }).dur += s.duration; if (s.duration >= GOAL) byDay[k].goal = true; });
  const offset = (new Date(y, m, 1).getDay() + 6) % 7, days = new Date(y, m + 1, 0).getDate();
  const today = dayKey(Date.now());
  let html = '<span></span>'.repeat(offset);
  for (let d = 1; d <= days; d++) {
    const k = `${y}-${m}-${d}`, info = byDay[k];
    const cls = ['day', info && 'has', info?.goal && 'gd', k === today && 'today', k === selDay && 'sel'].filter(Boolean).join(' ');
    html += info ? `<button class="${cls}" data-k="${k}" aria-label="${d}: ${mmss(info.dur)} spoken">${d}</button>` : `<span class="${cls}">${d}</span>`;
  }
  $('#cal-grid').innerHTML = html;
}
$('#cal-grid').addEventListener('click', e => {
  const b = e.target.closest('.day[data-k]'); if (!b) return;
  selDay = selDay === b.dataset.k ? null : b.dataset.k;
  renderCalendar(); renderDay();
});
function renderDay() {
  const card = $('#day-card');
  const list = selDay ? sessions.filter(s => dayKey(s.start) === selDay) : [];
  if (!list.length) { card.classList.add('hidden'); return; }
  const d = new Date(list[0].start);
  card.innerHTML = `<div class="dc-head"><span>${d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</span><span>${hm(sum(list))}</span></div>` +
    list.map(s => `<div class="row"><span class="flag sm">${FLAGS[s.lang]}</span><span class="h-main"><b>${LANGS[s.lang].name}${s.duration >= GOAL ? `<span class="goal">${CHECK}GOAL</span>` : ''}</b>` +
      `<small>${new Date(s.start).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</small></span><span class="du">${mmss(s.duration)}</span></div>`).join('');
  card.classList.remove('hidden');
}
function wordsOf(s) { const r = wordLog.find(r => r.id === 'w' + s.start); return r ? ` · <span class="h-words">${r.words.toLocaleString('en-US')} words</span>` : ''; }
function renderHistory() {
  const ul = $('#history');
  renderDay();
  if (!sessions.length) { ul.innerHTML = '<li class="empty">No sessions yet</li>'; return; }
  ul.innerHTML = sessions.map(s => {
    const d = new Date(s.start);
    return `<li><span class="h-date"><b>${d.getDate()}</b><small>${d.toLocaleDateString('en-US', { weekday: 'short' })}</small></span>
      <span class="h-main"><b>${LANGS[s.lang].name}${s.duration >= GOAL ? `<span class="goal">${CHECK}GOAL</span>` : ''}</b>` +
      `<small>${d.toLocaleDateString('en-US', { month: 'short' })} · ${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}${wordsOf(s)}</small></span>
      <span class="h-dur">${mmss(s.duration)}</span></li>`;
  }).join('');
}

/* ---------- boot ---------- */
renderHome();
history.replaceState(null, '', '#home');
try {
  const a = JSON.parse(localStorage.getItem(ACTIVE_KEY));
  if (a && LANGS[a.lang]) { openConversation(a.lang); startConversation(a.start); toast('Session resumed'); }
} catch {}
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('sw.js'));
