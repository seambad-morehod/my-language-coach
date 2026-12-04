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
  en: `<svg viewBox="0 0 190 100" preserveAspectRatio="xMinYMid slice"><rect width="190" height="100" fill="#b22234"/>${
    [1,3,5,7,9,11].map(i => `<rect y="${i*100/13}" width="190" height="${100/13}" fill="#fff"/>`).join('')
  }<rect width="76" height="${700/13}" fill="#3c3b6e"/>${
    Array.from({length:5},(_,r)=>Array.from({length:6},(_,c)=>`<circle cx="${6.3+c*12.6}" cy="${5.4+r*10.8}" r="2.2" fill="#fff"/>`).join('')).join('')
  }</svg>`,
  lv: `<svg viewBox="0 0 20 10" preserveAspectRatio="xMidYMid slice"><rect width="20" height="10" fill="#9e3039"/><rect y="4" width="20" height="2" fill="#fff"/></svg>`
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
  window.Progress?.addUtterance(id, conv.lang, conv.start, String(text).trim());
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
  setMic(false);
}
function setStatus(text, cls) { const p = $('#conv-status'); p.textContent = text; p.className = 'status-pill ' + cls; }

/* The practice clock starts at the user's FIRST real utterance (first non-empty Gemini Live input transcription),
   not at the Start tap and not at connection — connecting/waiting time is never counted. Once started it runs
   continuously (pauses and Gemini replies do not stop or reset it). conv.start === 0 means "not started yet". */
function startClock(t = Date.now()) {
  if (conv.start) return;
  conv.start = t;
  try { localStorage.setItem(ACTIVE_KEY, JSON.stringify({ lang: conv.lang, start: conv.start })); } catch {}
  update();
}
function startConversation(resumeStart) {
  conv.running = true;
  conv.start = 0;
  $('#btn-start').classList.add('hidden'); $('#btn-end').classList.remove('hidden');
  setMic(true);
  conv.tick = setInterval(update, 250);
  if (resumeStart) startClock(resumeStart);
  if (Live.enabled() && !resumeStart) beginLive();
  else if (Live.enabled()) { setMic(false); setRetry('Session resumed — tap here to reconnect.'); }
  else { startClock(); startMockLines(); }   // demo mode (no voice backend): nothing to listen to, clock starts right away
  update();
  requestWakeLock();
}
// Without the separate microphone button, the coach line itself becomes the "reconnect" control when needed.
function setRetry(text) { const el = $('#coach-line'); el.textContent = text; el.classList.add('retry'); }
$('#coach-line').addEventListener('click', () => {
  const el = $('#coach-line');
  if (!el.classList.contains('retry') || !conv.running) return;
  el.classList.remove('retry'); setMic(true); beginLive();
});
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
      },
      coach: text => { $('#coach-line').textContent = text; },
      user: text => { if (tokenize(text).length) startClock(); addUserSpeech(text); },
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
  toast(conv.start ? msg + ' · timer keeps running' : msg);
  setMic(false);
  setRetry('Voice coach offline. Tap here to retry.');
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

const MIN_SESSION = 60;   // seconds of real practice needed for a conversation to be saved and analysed
function elapsed() { return conv.start ? Math.floor((Date.now() - conv.start) / 1000) : 0; }
function update() {
  const e = elapsed(), timer = $('#timer');
  if (conv.running && !conv.start) {   // connected or connecting, but the user hasn't spoken yet
    timer.textContent = mmss(GOAL); setDial(0, false);
    $('#timer-sub').textContent = conv.live === 'live' ? 'Starts when you speak' : 'Connecting…';
    setStatus(conv.live === 'live' ? 'Listening' : 'Connecting', conv.live === 'live' ? 'live' : '');
    return;
  }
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
  $('#waves').classList.toggle('on', on);
}
$('#btn-start').addEventListener('click', () => startConversation());
$('#btn-end').addEventListener('click', askEnd);

function askEnd() {
  const e = elapsed();
  $('#confirm-time').textContent = mmss(e);
  $('#confirm-goal').classList.toggle('hidden', e < GOAL);
  $('#confirm-text').textContent = e < MIN_SESSION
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
  // dur = real practice time (from the user's first utterance, see startClock). Under MIN_SESSION nothing is kept:
  // no session, no word counts, no transcript, no analysis — for both languages alike.
  const saved = conv.start && dur >= MIN_SESSION;
  if (saved) {
    sessions.unshift({ id: 's' + conv.start, lang: conv.lang, start: conv.start, duration: dur });
    save(sessions); toast(`Saved · ${mmss(dur)} of ${LANGS[conv.lang].name}`, true);
  } else {
    if (conv.start) { const wid = 'w' + conv.start; wordLog = wordLog.filter(r => r.id !== wid); saveWords(); window.Progress?.discard(wid); }
    toast('Session too short — not saved');
  }
  resetConvUI();
  if (saved) window.Progress?.afterSession();
  if (location.hash === '#conversation') history.back();
  go('home');
});

/* Keep screen awake during a session */
let wakeLock = null;
async function requestWakeLock() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
function releaseWakeLock() { wakeLock?.release?.(); wakeLock = null; }
document.addEventListener('visibilitychange', () => { if (!document.hidden && conv.running) { requestWakeLock(); update(); } });

/* ---------- home ---------- */
/* per-language practice data (completed conversations from the time log) */
const langSes = l => sessions.filter(s => s.lang === l);
/* Streak Freeze — per language, stored separately from sessions (sessions/statistics are never touched).
   A frozen day only BRIDGES the streak: it is never counted as a practice day. It can only be set for TODAY,
   only while a streak is alive and today has no practice yet, so a broken streak can never be restored retroactively. */
const FREEZE_KEY = 'mlc.freezes.v1';
let freezes = (() => { try { const v = JSON.parse(localStorage.getItem(FREEZE_KEY)); if (v && typeof v === 'object') return { en: v.en || [], lv: v.lv || [] }; } catch {} return { en: [], lv: [] }; })();
const saveFreezes = () => { try { localStorage.setItem(FREEZE_KEY, JSON.stringify(freezes)); } catch {} };
const practiceDays = l => new Set(langSes(l).map(s => dayKey(s.start)));
const frozenDays = (l, p = practiceDays(l)) => new Set((freezes[l] || []).filter(k => !p.has(k)));   // practice always wins over a freeze
function streak(l) {
  const days = practiceDays(l), frozen = frozenDays(l, days);
  const d = new Date(); let n = 0;
  if (!days.has(dayKey(d)) && !frozen.has(dayKey(d))) d.setDate(d.getDate() - 1);   // today not practised yet: streak may still be alive from yesterday
  for (;;) { const k = dayKey(d);
    if (days.has(k)) n++; else if (!frozen.has(k)) break;   // frozen day: streak continues, but is not counted
    d.setDate(d.getDate() - 1); }
  return n;
}
function freezeState(l) {
  const today = dayKey(Date.now()), p = practiceDays(l);
  if (p.has(today)) return 'practised';
  if (frozenDays(l, p).has(today)) return 'active';
  return streak(l) > 0 ? 'available' : 'nostreak';
}
function setFreeze(l, on) {
  const today = dayKey(Date.now()), st = freezeState(l);
  if (on && st !== 'available') return;
  freezes[l] = (freezes[l] || []).filter(k => k !== today);
  if (on) freezes[l].push(today);
  saveFreezes(); renderHome(); renderDetail();
}
function mondayOf(t = Date.now()) { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d; }
function weekMinutes(l) {                 // minutes per day Mon–Sun of the current week, this language only
  const mon = mondayOf();
  return Array.from({ length: 7 }, (_, i) => { const d = new Date(mon); d.setDate(mon.getDate() + i);
    return sum(langSes(l).filter(s => dayKey(s.start) === dayKey(d))) / 60; });
}
function renderHome() {
  const h = new Date().getHours();
  $('#greeting').textContent = h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  $('#today-date').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
  const todayIdx = (new Date().getDay() + 6) % 7;
  for (const l of ['en', 'lv']) {
    $(`[data-streak="${l}"]`).textContent = streak(l);
    const days = practiceDays(l), frozen = frozenDays(l, days);
    $(`[data-dots="${l}"]`).innerHTML = Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 6 + i);
      return `<i class="${days.has(dayKey(d)) ? 'on' : frozen.has(dayKey(d)) ? 'fz' : ''}${i === 6 ? ' today' : ''}"></i>`; }).join('');
    const mins = weekMinutes(l), max = Math.max(10, ...mins);
    $(`[data-week="${l}"]`).textContent = Math.round(mins.reduce((x, y) => x + y, 0));
    $(`[data-bars="${l}"]`).innerHTML = mins.map((m, i) =>
      `<i class="${m > 0 ? 'on' : ''}${i === todayIdx ? ' today' : ''}" style="height:${Math.max(14, Math.round(m / max * 100))}%"></i>`).join('');
  }
}

/* ---------- detail sheet: streak calendar / minutes this week (per language) ---------- */
let detail = null;   // { kind: 'streak' | 'week', lang, month: Date, sel: dayKey|null }
function openDetail(kind, lang) {
  const m = new Date(); m.setDate(1);
  detail = { kind, lang, month: m, sel: null };
  $('#detail').dataset.lang = lang; $('#detail').dataset.kind = kind;
  $('#detail-flag').innerHTML = FLAGS[lang];
  renderDetail();
  $('#detail').classList.remove('hidden');
}
function closeDetail() { $('#detail').classList.add('hidden'); detail = null; }
const CHEV = '<svg class="chev" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>';
function sessionRows(list) {
  return list.map(s => { const d = new Date(s.start);
    return `<button class="row press" data-review="${s.start}" aria-label="Open lesson review"><span class="grow">${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}` +
      `<small>${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</small></span>${s.duration >= GOAL ? `<span class="goal">${CHECK}GOAL</span>` : ''}<span class="du">${mmss(s.duration)}</span>${CHEV}</button>`; }).join('');
}
function renderDetail() {
  if (!detail) return;
  const { kind, lang } = detail, name = LANGS[lang].name, list = langSes(lang);
  const sheet = $('#detail .detail-sheet');
  sheet.style.setProperty('--acc', lang === 'en' ? 'var(--blue2)' : 'var(--violet)');
  sheet.style.setProperty('--accT', lang === 'en' ? 'var(--blueT)' : 'var(--violetT)');
  sheet.style.setProperty('--accS', lang === 'en' ? 'var(--blue)' : 'var(--violet)');
  if (kind === 'review') {   // one lesson's own stored review (opened from either calendar)
    $('#detail-title').textContent = `${name} · Lesson review`;
    $('#detail-body').innerHTML = (detail.back ? `<button class="rv-back press" data-back>${'<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>'}Calendar</button>` : '') +
      (window.Progress ? Progress.sessionReview(detail.review) : '');
    return;
  }
  if (kind === 'streak') {
    $('#detail-title').textContent = `${name} · Day streak`;
    const y = detail.month.getFullYear(), mo = detail.month.getMonth(), byDay = {};
    list.forEach(s => (byDay[dayKey(s.start)] ||= []).push(s));
    const offset = (new Date(y, mo, 1).getDay() + 6) % 7, days = new Date(y, mo + 1, 0).getDate(), today = dayKey(Date.now());
    const frozen = frozenDays(lang), first = list.length ? new Date(Math.min(...list.map(s => s.start))).setHours(0, 0, 0, 0) : Infinity;
    const midnight = new Date().setHours(0, 0, 0, 0);
    let cells = '<span></span>'.repeat(offset), monthFrozen = 0;
    for (let d = 1; d <= days; d++) { const k = `${y}-${mo}-${d}`, has = byDay[k], t0 = new Date(y, mo, d).getTime();
      const fz = !has && frozen.has(k); if (fz) monthFrozen++;
      const missed = !has && !fz && t0 >= first && t0 < midnight;   // a past day after the first session, with no practice and no freeze
      const cls = ['day', has && 'has', fz && 'fz', missed && 'miss', has?.some(s => s.duration >= GOAL) && 'gd', k === today && 'today', k === detail.sel && 'sel'].filter(Boolean).join(' ');
      cells += has ? `<button class="${cls}" data-k="${k}">${d}</button>` : `<span class="${cls}"${fz ? ' title="Streak Freeze"' : ''}>${d}</span>`; }
    const monthDays = Object.keys(byDay).filter(k => k.startsWith(`${y}-${mo}-`)).length;
    const st = freezeState(lang);
    const fzText = { available: 'Available — tap to protect today.', active: 'Active — today is protected. It won’t count as a practice day.',
      practised: 'Not needed — you practised today.', nostreak: 'No active streak to protect yet.' }[st];
    const fzBtn = st === 'available' ? '<button class="fz-btn press" data-freeze="on">Freeze today</button>'
      : st === 'active' ? '<button class="fz-btn off press" data-freeze="off">Cancel</button>' : '';
    const selList = detail.sel ? (byDay[detail.sel] || []) : [];
    $('#detail-body').innerHTML = `<div class="dt-big"><b>${streak(lang)}</b><small>day streak · ${monthDays} practice day${monthDays === 1 ? '' : 's'} this month${monthFrozen ? ` · ${monthFrozen} frozen` : ''}</small></div>
      <div class="fz-card ${st}"><span class="fz-ic"><svg viewBox="0 0 24 24"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5"/></svg></span>
        <span class="fz-txt"><b>Streak Freeze</b><small>Protect your streak when you need a day off.</small><em>${fzText}</em></span>${fzBtn}</div>
      <div class="cal-head"><span class="lab">${detail.month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</span>
        <div class="cal-nav"><button class="icon-btn sm press" data-m="-1" aria-label="Previous month"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>
        <button class="icon-btn sm press" data-m="1" aria-label="Next month"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button></div></div>
      <div class="cal-grid dow"><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span><span>S</span></div>
      <div class="cal-grid dt-cal">${cells}</div>
      <div class="dt-legend"><span><i class="lg-p"></i>Practiced</span><span><i class="lg-f"></i>Frozen</span><span><i class="lg-m"></i>Missed</span></div>
      <div class="dt-list">${selList.length ? sessionRows(selList) : `<p class="pc-empty">${list.length ? 'Tap a highlighted day to see its sessions.' : `No ${name} sessions yet.`}</p>`}</div>`;
  } else {
    $('#detail-title').textContent = `${name} · This week`;
    const mins = weekMinutes(lang), max = Math.max(10, ...mins), total = mins.reduce((x, y) => x + y, 0), todayIdx = (new Date().getDay() + 6) % 7;
    const mon = mondayOf(), weekList = list.filter(s => s.start >= mon.getTime());
    $('#detail-body').innerHTML = `<div class="dt-big"><b>${Math.round(total)}</b><small>min this week · ${weekList.length} session${weekList.length === 1 ? '' : 's'}</small></div>
      <div class="wk-chart">${mins.map((m, i) => `<div class="${i === todayIdx ? 'today' : ''}"><em>${m ? Math.round(m) : ''}</em><i class="${m > 0 ? 'on' : ''}" style="height:${Math.max(3, Math.round(m / max * 100))}%"></i><span>${'MTWTFSS'[i]}</span></div>`).join('')}</div>
      <div class="dt-list">${weekList.length ? sessionRows(weekList) : `<p class="pc-empty">No ${name} practice yet this week.</p>`}</div>`;
  }
}
$$('[data-detail]').forEach(b => b.addEventListener('click', () => openDetail(b.dataset.detail, b.dataset.dlang)));
$('#detail-close').addEventListener('click', closeDetail);
$('#detail').addEventListener('click', e => {
  if (e.target.id === 'detail') return closeDetail();
  const m = e.target.closest('[data-m]'); if (m) { detail.month.setMonth(detail.month.getMonth() + Number(m.dataset.m)); detail.sel = null; return renderDetail(); }
  const rv = e.target.closest('[data-review]');
  if (rv) { Object.assign(detail, { kind: 'review', review: Number(rv.dataset.review), back: true }); $('#detail').dataset.kind = 'review'; renderDetail(); $('#detail .detail-sheet').scrollTop = 0; return; }
  if (e.target.closest('[data-back]')) { Object.assign(detail, { kind: 'streak', back: false }); $('#detail').dataset.kind = 'streak'; return renderDetail(); }
  const f = e.target.closest('[data-freeze]'); if (f) return setFreeze(detail.lang, f.dataset.freeze === 'on');
  const d = e.target.closest('.dt-cal .day[data-k]'); if (d) { detail.sel = detail.sel === d.dataset.k ? null : d.dataset.k; renderDetail(); }
});

/* ---------- stats ---------- */
let calMonth = new Date(); calMonth.setDate(1);
$('#cal-prev').addEventListener('click', () => { calMonth.setMonth(calMonth.getMonth() - 1); renderCalendar(); });
$('#cal-next').addEventListener('click', () => { calMonth.setMonth(calMonth.getMonth() + 1); renderCalendar(); });

function renderStats() {
  window.Progress?.render();
  window.Progress?.runQueue();   // opening My Progress also picks up anything still waiting for analysis
  renderCalendar(); renderHistory();
}
// sessions of the language selected in My Progress (EN and LV are never mixed)
const langSessions = () => { const l = window.Progress?.lang; return l ? sessions.filter(s => s.lang === l) : sessions; };

let selDay = null;   // dayKey of the selected calendar date
function renderCalendar() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('#cal-title').textContent = calMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const byDay = {};
  langSessions().forEach(s => { const k = dayKey(s.start); (byDay[k] ||= { dur: 0, goal: false }).dur += s.duration; if (s.duration >= GOAL) byDay[k].goal = true; });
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
// My Progress calendar → tap a session of the selected day → its own lesson review
$('#day-card').addEventListener('click', e => {
  const rv = e.target.closest('[data-review]'); if (!rv) return;
  const s = sessions.find(x => x.start === Number(rv.dataset.review)); if (!s) return;
  openDetail('review', s.lang); Object.assign(detail, { review: s.start, back: false }); renderDetail();
});
function renderDay() {
  const card = $('#day-card');
  const list = selDay ? langSessions().filter(s => dayKey(s.start) === selDay) : [];
  if (!list.length) { card.classList.add('hidden'); return; }
  const d = new Date(list[0].start);
  card.innerHTML = `<div class="dc-head"><span>${d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}</span><span>${hm(sum(list))}</span></div>` +
    list.map(s => `<button class="row press" data-review="${s.start}" aria-label="Open lesson review"><span class="flag sm">${FLAGS[s.lang]}</span><span class="h-main"><b>${LANGS[s.lang].name}${s.duration >= GOAL ? `<span class="goal">${CHECK}GOAL</span>` : ''}</b>` +
      `<small>${new Date(s.start).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</small></span><span class="du">${mmss(s.duration)}</span>${CHEV}</button>`).join('');
  card.classList.remove('hidden');
}
function wordsOf(s) { const r = wordLog.find(r => r.id === 'w' + s.start); return r ? ` · <span class="h-words">${r.words.toLocaleString('en-US')} words</span>` : ''; }
function renderHistory() {
  const ul = $('#history');
  renderDay();
  const list = langSessions();
  if (!list.length) { ul.innerHTML = '<li class="empty">No sessions yet</li>'; return; }
  ul.innerHTML = list.map(s => {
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
