'use strict';
/* My Progress — per-language progress analysis (English and Latvian are kept fully separate).
   Data sources (all on this device):
   - mlc.sessions.v1    speaking time per completed conversation (existing)
   - mlc.words.v1       words spoken / unique words per conversation (existing)
   - mlc.transcripts.v1 the user's OWN utterances (Gemini Live input transcription), per conversation
   - mlc.analysis.v1    post-session analysis results, one per conversation (never re-analysed)
   - mlc.reports.v1     weekly reports, one per language per week
   Analysis runs only AFTER a conversation (and retries later if offline) — never during it. */
const Progress = (() => {
  const TR_KEY = 'mlc.transcripts.v1', AN_KEY = 'mlc.analysis.v1', REP_KEY = 'mlc.reports.v1', UI_KEY = 'mlc.progress.ui';
  const AN_VERSION = 1, MIN_WORDS = 15, MAX_TRIES = 5, RETRY_MS = 60e3;   // retries after 1, 2, 4, 8 min
  const read = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

  let transcripts = read(TR_KEY, []);           // [{ id, lang, start, utt: [text, ...] }]
  let analysis = read(AN_KEY, {});              // { id: { v, lang, start, at, model, grammar, natural, structures } | { failed, tries, next } }
  let reports = read(REP_KEY, {});              // { 'en:<weekStart>': { at, based, data, report } }
  const ui = Object.assign({ lang: 'en', period: 'all' }, read(UI_KEY, {}));
  let busy = false, again = false, retryTimer = null;

  /* ---------- capture (called by app.js for every recognised user utterance) ---------- */
  function addUtterance(id, lang, start, text) {
    if (!text) return;
    let rec = transcripts.find(r => r.id === id);
    if (!rec) { rec = { id, lang, start, utt: [] }; transcripts.unshift(rec); }
    rec.utt.push(text);
    write(TR_KEY, transcripts);
  }

  /* ---------- helpers ---------- */
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const norm = s => String(s).toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const fmt = n => Math.round(n).toLocaleString('en-US');
  function periodStart(p) {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    if (p === 'week') d.setDate(d.getDate() - (d.getDay() + 6) % 7);
    if (p === 'month') d.setDate(1);
    return p === 'all' ? 0 : d.getTime();
  }
  const weekStart = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d.getTime(); };
  const WEEK = 7 * 864e5;
  const inRange = (t, a, b) => t >= a && t < b;

  const STOP = {
    en: new Set('i you he she it we they me him her us them my your his its our their a an the and or but so to of in on at for with from by about as is am are was were be been being do does did have has had will would can could should not no yes yeah ok okay um uh like just that this these those there here what which who when where why how if then than too very really also oh well'.split(' ')),
    lv: new Set('es tu viņš viņa mēs jūs viņi viņas man tev viņam viņai mums jums viņiem mani tevi mans mana tavs tava savs sava un vai bet ka kā ir nav bija būs būt uz no ar par pie pēc līdz bez kas ko kur kad tas tā tie tās šis šī jā nē nu ē arī tikai ļoti jau vēl te tur to tam tai'.split(' '))
  };
  const LINKERS = {
    en: new Set('because so but although though however actually anyway then also while since unless if when whereas therefore besides instead otherwise meanwhile finally basically plus'.split(' ')),
    lv: new Set('jo tāpēc bet tomēr taču kad ja arī tad tāpat turklāt kaut lai kamēr tātad proti savukārt pirmkārt otrkārt beigās'.split(' '))
  };
  const CAT_LABEL = { verb_tenses: 'Verb tenses', articles: 'Articles', prepositions: 'Prepositions', word_order: 'Word order',
    sentence_structure: 'Sentence structure', agreement: 'Agreement', word_form: 'Word form', cases_endings: 'Cases & endings', pronouns: 'Pronouns', other: 'Other' };
  const NAT_LABEL = { unnatural: 'Sounds unnatural', too_formal: 'Too formal', calque: 'Translated literally', better_alternative: 'More natural option' };

  /* ---------- post-session analysis queue ---------- */
  const wordsIn = rec => rec.utt.reduce((n, u) => n + tokenize(u).length, 0);
  function pending() {
    const now = Date.now(), active = conv.running ? 'w' + conv.start : null;
    // only conversations that were actually SAVED as sessions (>= MIN_SESSION s of practice) are ever analysed
    const saved = new Set(sessions.filter(s => s.duration >= MIN_SESSION).map(s => 'w' + s.start));
    return transcripts.filter(r => r.id !== active && saved.has(r.id) && !(analysis[r.id]?.v >= AN_VERSION) && wordsIn(r) >= MIN_WORDS &&
      !(analysis[r.id]?.failed && (analysis[r.id].tries >= MAX_TRIES || analysis[r.id].next > now)));
  }
  const knownPatterns = lang => [...new Set(Object.values(analysis).filter(a => a.lang === lang && a.grammar).flatMap(a => a.grammar.map(g => g.pattern)))].slice(0, 60);
  // keep only items whose quoted sentence really occurs in what the user said (guards against invented examples)
  function verify(items, field, rec) {
    const said = norm(rec.utt.join(' '));
    const seen = new Set();
    return (items || []).filter(x => { const o = norm(x[field] || ''); if (!o || o.length < 3 || !said.includes(o) || seen.has(o)) return false; seen.add(o); return true; })
      .map(x => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, String(v).slice(0, 400)])));
  }
  async function analyzeOne(rec) {
    const base = window.MLC_CONFIG?.backendUrl; if (!base || !Live.getPass()) throw new Error('offline');
    const r = await fetch(base.replace(/\/$/, '') + '/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Access-Key': Live.getPass() },
      body: JSON.stringify({ lang: rec.lang, utterances: rec.utt, knownPatterns: knownPatterns(rec.lang) })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) { const e = new Error(d.error || 'failed'); e.status = r.status; throw e; }
    analysis[rec.id] = { v: AN_VERSION, lang: rec.lang, start: rec.start, at: Date.now(), model: d.model,
      grammar: verify(d.grammar, 'original', rec), natural: verify(d.natural, 'original', rec),
      structures: [...new Set((d.structures || []).map(String))] };
    write(AN_KEY, analysis);
  }
  // A call that arrives while a run is in progress is no longer dropped: the run repeats once it finishes,
  // so a conversation that ends during an earlier analysis is still analysed right away.
  async function runQueue() {
    if (busy) { again = true; return; }
    if (!navigator.onLine) return;
    const list = pending(); if (!list.length) return scheduleRetry();
    busy = true; again = false; status();
    for (const rec of list) {
      if (analysis[rec.id]?.v >= AN_VERSION) continue;   // never analyse the same conversation twice
      try { await analyzeOne(rec); }
      catch (e) {
        const a = analysis[rec.id] || {}; const tries = (a.tries || 0) + 1;
        analysis[rec.id] = { failed: true, lang: rec.lang, start: rec.start, tries, next: Date.now() + RETRY_MS * 2 ** (tries - 1), reason: e.message };
        write(AN_KEY, analysis);
        if (e.message === 'offline') break;
      }
      refreshViews();
    }
    busy = false; status();
    refreshViews();
    if (again) return runQueue();
    scheduleRetry();
  }
  // a failed analysis is retried automatically while the app is open (not only after a reload)
  function scheduleRetry() {
    clearTimeout(retryTimer);
    const next = Object.values(analysis).filter(a => a.failed && a.tries < MAX_TRIES).map(a => a.next);
    if (next.length) retryTimer = setTimeout(runQueue, Math.max(1000, Math.min(...next) - Date.now() + 500));
  }
  function refreshViews() {
    if (current === 'stats') render();
    if (typeof renderDetail === 'function' && typeof detail !== 'undefined' && detail?.kind === 'review') renderDetail();
  }
  function afterSession() { setTimeout(runQueue, 800); }

  /* ---------- aggregation for one language + period ---------- */
  function collect(lang, from, to = Infinity) {
    const ses = sessions.filter(s => s.lang === lang && inRange(s.start, from, to));
    const wl = wordLog.filter(r => r.lang === lang && inRange(r.start, from, to));
    const tr = transcripts.filter(r => r.lang === lang && inRange(r.start, from, to));
    const an = Object.entries(analysis).filter(([, a]) => a.lang === lang && a.v && inRange(a.start, from, to)).map(([id, a]) => ({ id, ...a }));
    const uniq = new Set(); wl.forEach(r => r.uniq.forEach(w => uniq.add(w)));
    return { ses, wl, tr, an, uniq,
      time: ses.reduce((n, s) => n + s.duration, 0), words: wl.reduce((n, r) => n + r.words, 0),
      days: new Set([...ses, ...wl].map(x => dayKey(x.start))).size };
  }
  function grammarPatterns(an) {
    const map = new Map();
    an.slice().sort((a, b) => a.start - b.start).forEach(a => a.grammar.forEach(g => {
      const k = g.pattern.toLowerCase().trim();
      const p = map.get(k) || { pattern: g.pattern, category: g.category, count: 0, sessions: new Set(), last: null };
      p.count++; p.sessions.add(a.id); p.last = g; map.set(k, p);
    }));
    return [...map.values()].sort((a, b) => b.count - a.count || b.sessions.size - a.sessions.size);
  }
  function speakingMetrics(tr) {
    const utt = tr.flatMap(r => r.utt);
    const words = utt.reduce((n, u) => n + tokenize(u).length, 0);
    if (words < 50) return null;
    const sentences = utt.flatMap(u => u.split(/[.!?…]+/)).map(s => tokenize(s).length).filter(n => n > 0);
    const lang = tr[0].lang, linkers = utt.flatMap(u => tokenize(u)).filter(w => LINKERS[lang].has(w)).length;
    return { turns: utt.length, words, perTurn: words / utt.length, perSentence: sentences.reduce((a, b) => a + b, 0) / sentences.length,
      linkersPer100: linkers / words * 100 };
  }
  // vocabulary diversity: moving-average type–token ratio over 50-word windows (length-independent), ×100
  function diversity(tr) {
    const toks = tr.slice().sort((a, b) => a.start - b.start).flatMap(r => r.utt.flatMap(u => tokenize(u)));
    if (toks.length < 50) return null;
    let sum = 0, n = 0;
    for (let i = 0; i + 50 <= toks.length; i += 10) { sum += new Set(toks.slice(i, i + 50)).size / 50; n++; }
    return sum / n * 100;
  }
  function firstUse(lang) {          // word → first time it was ever spoken in this language
    const first = new Map();
    wordLog.filter(r => r.lang === lang).sort((a, b) => a.start - b.start).forEach(r => r.uniq.forEach(w => { if (!first.has(w)) first.set(w, r.start); }));
    return first;
  }
  function weeklySeries(lang, fn, weeks = 8) {
    const now = weekStart(Date.now()), out = [];
    for (let i = weeks - 1; i >= 0; i--) { const a = now - i * WEEK; out.push({ week: a, value: fn(collect(lang, a, a + WEEK)) }); }
    return out;
  }

  /* ---------- rendering ---------- */
  const empty = msg => `<p class="pc-empty">${msg}</p>`;
  const bars = (series, fmtv) => {
    const vals = series.map(s => s.value).filter(v => v != null), max = Math.max(...vals, 1);
    return `<div class="spark">${series.map((s, i) => `<span class="${i === series.length - 1 ? 'now' : ''}" title="${s.value == null ? 'no data' : fmtv(s.value)}" style="height:${s.value == null ? 4 : Math.max(8, s.value / max * 100)}%"></span>`).join('')}</div>
      <div class="spark-k"><span>8 weeks ago</span><span>this week</span></div>`;
  };

  function render() {
    const lang = ui.lang, from = periodStart(ui.period), c = collect(lang, from);
    $('#pg-lang').dataset.active = lang; $('#pg-period').dataset.active = ui.period;
    $$('#pg-lang .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.v === lang));
    $$('#pg-period .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.v === ui.period));
    $('#stats').dataset.lang = lang;
    $('#m-time').textContent = hm(c.time); $('#m-words').textContent = fmt(c.words); $('#m-unique').textContent = fmt(c.uniq.size);
    $('#m-days').textContent = c.days; $('#m-sessions').textContent = c.ses.length;
    status();
    renderWeekly(lang); renderGrammar(c); renderNatural(c); renderVocab(lang, c, from); renderSpeaking(lang, c);
  }

  function renderGrammar(c) {
    const pats = grammarPatterns(c.an), recurring = pats.filter(p => p.count >= 2);
    if (!c.an.length) return $('#gr-body').innerHTML = empty('Insights appear after your first analysed conversation.');
    // the latest analysed conversation's own findings are always visible right after the lesson, even before they repeat
    const latest = c.an.reduce((a, b) => (b.start > a.start ? b : a)), shown = new Set(recurring.slice(0, 6).map(p => p.pattern.toLowerCase().trim()));
    const fresh = latest.grammar.filter(g => !shown.has(g.pattern.toLowerCase().trim())).slice(0, 3);
    const once = pats.filter(p => p.count < 2).length - fresh.filter(g => pats.find(p => p.pattern.toLowerCase().trim() === g.pattern.toLowerCase().trim())?.count < 2).length;
    $('#gr-body').innerHTML = (recurring.length ? recurring.slice(0, 6).map(p => `
      <div class="ins">
        <div class="ins-top"><span class="chip blue">${CAT_LABEL[p.category] || 'Grammar'}</span><span class="ins-count">×${p.count}${p.sessions.size > 1 ? ` · ${p.sessions.size} conversations` : ''}</span></div>
        <p class="ins-title">${esc(p.pattern)}</p>
        <p class="said">${esc(p.last.original)}</p>
        <p class="better">${esc(p.last.corrected)}</p>
        <p class="why">${esc(p.last.explanation)}</p>
      </div>`).join('') : empty('No repeated grammar patterns yet — great.')) +
      (fresh.length ? `<p class="sub-lab">From your latest conversation · ${new Date(latest.start).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</p>` + fresh.map(grammarItem).join('') : '') +
      (once ? `<p class="pc-foot">${once} single slip${once > 1 ? 's' : ''} not shown — a pattern is listed only after it repeats.</p>` : '');
  }

  const grammarItem = g => `
      <div class="ins">
        <div class="ins-top"><span class="chip blue">${CAT_LABEL[g.category] || 'Grammar'}</span></div>
        <p class="ins-title">${esc(g.pattern)}</p>
        <p class="said">${esc(g.original)}</p>
        <p class="better">${esc(g.corrected)}</p>
        <p class="why">${esc(g.explanation)}</p>
      </div>`;
  const naturalItem = n => `
      <div class="ins">
        <div class="ins-top"><span class="chip green">${NAT_LABEL[n.type] || 'Natural'}</span></div>
        <p class="said">${esc(n.original)}</p>
        <p class="better">${esc(n.natural)}</p>
        <p class="why">${esc(n.note)}</p>
      </div>`;

  /* ---------- one lesson's own review (read-only: built from that conversation's stored analysis/words/transcript,
     never from the accumulated statistics; a stored analysis is never re-run, so old reviews never change) ---------- */
  function sessionReview(start) {
    const id = 'w' + start, ses = sessions.find(s => s.start === start); if (!ses) return empty('Session not found.');
    const lang = ses.lang, a = analysis[id], tr = transcripts.find(r => r.id === id), wl = wordLog.find(r => r.id === id);
    const d = new Date(start);
    const head = `<div class="rv-meta"><b>${d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })} · ${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</b>
      <span>${mmss(ses.duration)} of practice${wl ? ` · ${fmt(wl.words)} words` : ''}</span></div>`;
    const sec = (cls, title, body) => `<section class="rv-sec"><div class="pc-head"><span class="pc-ic ${cls}">${ICON[cls]}</span><h2>${title}</h2></div>${body}</section>`;
    let gr, nat;
    if (a?.v) {
      gr = a.grammar.length ? a.grammar.map(grammarItem).join('') : empty('No grammar mistakes found in this lesson.');
      nat = a.natural.length ? a.natural.map(naturalItem).join('') : empty('Everything you said sounded natural.');
    } else {
      const why = !tr ? 'No transcript was saved for this lesson, so it has no review.'
        : wordsIn(tr) < MIN_WORDS ? 'Too little speech was recognised in this lesson to analyse.'
        : busy ? 'Analysing this lesson…'
        : a?.failed && a.tries >= MAX_TRIES ? 'Analysis was not possible for this lesson.'
        : 'Waiting for analysis — it runs automatically when you are online.';
      gr = nat = empty(why);
    }
    let voc;
    if (!wl) voc = empty('No word statistics for this lesson.');
    else {
      const freq = new Map();
      (tr?.utt || []).forEach(u => tokenize(u).forEach(w => { if (!STOP[lang].has(w) && w.length > 1 && !/^\d+$/.test(w)) freq.set(w, (freq.get(w) || 0) + 1); }));
      const top = [...freq.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12);
      const earlier = new Set(); wordLog.filter(r => r.lang === lang && r.start < start).forEach(r => r.uniq.forEach(w => earlier.add(w)));
      const fresh = wl.uniq.filter(w => !earlier.has(w) && !STOP[lang].has(w) && w.length > 1 && !/^\d+$/.test(w));
      voc = `<div class="kv"><span>Words spoken</span><b>${fmt(wl.words)}</b></div>
        <div class="kv"><span>Unique words</span><b>${fmt(wl.uniq.length)}</b></div>
        <div class="kv"><span>Words used for the first time</span><b class="green">${fmt(fresh.length)}</b></div>
        ${top.length ? `<p class="sub-lab">Most used</p><div class="chips">${top.map(([w, n]) => `<span class="wchip">${esc(w)}<i>${n}</i></span>`).join('')}</div>` : ''}
        ${fresh.length ? `<p class="sub-lab">First time in this lesson</p><div class="chips">${fresh.slice(0, 14).map(w => `<span class="wchip new">${esc(w)}</span>`).join('')}</div>` : ''}`;
    }
    return head + sec('blue', 'Grammar Insights', gr) + sec('green', 'Natural Expressions', nat) + sec('violet', 'Vocabulary Development', voc);
  }
  const ICON = {
    blue: '<svg viewBox="0 0 24 24"><path d="M5 19h14M7 15l5-10 5 10M9 11h6"/></svg>',
    green: '<svg viewBox="0 0 24 24"><path d="M4 12c4-7 12-7 16 0-4 7-12 7-16 0z"/><circle cx="12" cy="12" r="2.5"/></svg>',
    violet: '<svg viewBox="0 0 24 24"><path d="M5 4h10a4 4 0 0 1 4 4v12H9a4 4 0 0 1-4-4z"/><path d="M9 9h6M9 13h4"/></svg>' };

  function renderNatural(c) {
    const items = c.an.slice().sort((a, b) => b.start - a.start).flatMap(a => a.natural).slice(0, 6);
    if (!c.an.length) return $('#nat-body').innerHTML = empty('Appears after your first analysed conversation.');
    $('#nat-body').innerHTML = items.length ? items.map(naturalItem).join('') : empty('Everything you said sounded natural.');
  }

  function renderVocab(lang, c, from) {
    if (!c.words) return $('#voc-body').innerHTML = empty('Start a conversation to build your vocabulary profile.');
    const freq = new Map();
    c.tr.forEach(r => r.utt.forEach(u => tokenize(u).forEach(w => { if (!STOP[lang].has(w) && w.length > 1 && !/^\d+$/.test(w)) freq.set(w, (freq.get(w) || 0) + 1); })));
    const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    const first = firstUse(lang), newWords = [...first.entries()].filter(([, t]) => t >= from && from > 0).map(([w]) => w);
    const div = weeklySeries(lang, x => diversity(x.tr));
    $('#voc-body').innerHTML = `
      <div class="kv"><span>Words spoken</span><b>${fmt(c.words)}</b></div>
      <div class="kv"><span>Unique words</span><b>${fmt(c.uniq.size)}</b></div>
      ${from > 0 ? `<div class="kv"><span>New words in active use</span><b class="green">${fmt(newWords.length)}</b></div>` : ''}
      ${top.length ? `<p class="sub-lab">Most used</p><div class="chips">${top.map(([w, n]) => `<span class="wchip">${esc(w)}<i>${n}</i></span>`).join('')}</div>` : ''}
      ${newWords.length ? `<p class="sub-lab">New this period</p><div class="chips">${newWords.slice(0, 14).map(w => `<span class="wchip new">${esc(w)}</span>`).join('')}</div>` : ''}
      <p class="sub-lab">Vocabulary diversity by week</p>
      ${div.some(s => s.value != null) ? bars(div, v => v.toFixed(0) + ' / 100') + '<p class="pc-foot">Different words per 50-word stretch of your speech. Higher = more varied.</p>' : empty('Needs at least 50 words in a week.')}`;
  }

  function renderSpeaking(lang, c) {
    const m = speakingMetrics(c.tr);
    if (!m) return $('#spk-body').innerHTML = empty('Needs at least 50 words in this period.');
    const structs = new Set(c.an.flatMap(a => a.structures));
    const perTurn = weeklySeries(lang, x => speakingMetrics(x.tr)?.perTurn ?? null);
    $('#spk-body').innerHTML = `
      <div class="kv"><span>Average reply length</span><b>${m.perTurn.toFixed(1)} words</b></div>
      <div class="kv"><span>Average sentence length</span><b>≈ ${m.perSentence.toFixed(1)} words</b></div>
      <div class="kv"><span>Linking words</span><b>${m.linkersPer100.toFixed(1)} per 100 words</b></div>
      ${c.an.length ? `<div class="kv"><span>Different constructions used</span><b>${structs.size}</b></div>` : ''}
      <p class="sub-lab">Average reply length by week</p>
      ${bars(perTurn, v => v.toFixed(1) + ' words')}
      <p class="pc-foot">Sentence length is approximate: it relies on punctuation from speech recognition. Constructions come from the post-session analysis.</p>`;
  }

  /* ---------- weekly insights ---------- */
  function weekData(lang) {
    const now = weekStart(Date.now()), cur = collect(lang, now, now + WEEK), prev = collect(lang, now - WEEK, now), before = collect(lang, 0, now);
    const pCur = grammarPatterns(cur.an), pBefore = grammarPatterns(before.an);
    const curKeys = new Set(pCur.map(p => p.pattern.toLowerCase()));
    const first = firstUse(lang);
    const sm = x => { const m = speakingMetrics(x.tr); return m && { avgReplyWords: +m.perTurn.toFixed(1), avgSentenceWords: +m.perSentence.toFixed(1), linkingWordsPer100: +m.linkersPer100.toFixed(1) }; };
    return { weekStart: new Date(now).toISOString().slice(0, 10),
      thisWeek: { minutes: Math.round(cur.time / 60), sessions: cur.ses.length, practiceDays: cur.days, words: cur.words, uniqueWords: cur.uniq.size, diversity: diversity(cur.tr)?.toFixed(0) ?? null, speaking: sm(cur), analysedConversations: cur.an.length },
      lastWeek: { minutes: Math.round(prev.time / 60), sessions: prev.ses.length, words: prev.words, uniqueWords: prev.uniq.size, diversity: diversity(prev.tr)?.toFixed(0) ?? null, speaking: sm(prev) },
      newWordsThisWeek: [...first.entries()].filter(([, t]) => t >= now).map(([w]) => w).slice(0, 40),
      grammarThisWeek: pCur.slice(0, 8).map(p => ({ pattern: p.pattern, category: p.category, timesThisWeek: p.count, example: p.last.original, corrected: p.last.corrected })),
      grammarSeenBeforeButNotThisWeek: cur.words >= 150 ? pBefore.filter(p => p.count >= 2 && !curKeys.has(p.pattern.toLowerCase())).slice(0, 6).map(p => ({ pattern: p.pattern, timesBefore: p.count })) : [],
      naturalExpressionsThisWeek: cur.an.flatMap(a => a.natural).slice(0, 6).map(n => ({ said: n.original, natural: n.natural })),
      naturalExpressionsLastWeek: prev.an.flatMap(a => a.natural).length };
  }
  async function makeReport(lang) {
    const base = window.MLC_CONFIG?.backendUrl, data = weekData(lang), key = `${lang}:${data.weekStart}`;
    const btn = $('#wk-make'); if (btn) { btn.disabled = true; btn.textContent = 'Creating…'; }
    try {
      if (!base || !Live.getPass()) throw new Error('Connect the voice coach first (passphrase).');
      const r = await fetch(base.replace(/\/$/, '') + '/report', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Access-Key': Live.getPass() }, body: JSON.stringify({ lang, data }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(r.status === 429 ? 'Free limit reached — try again later.' : 'Could not create the report right now.');
      reports[key] = { at: Date.now(), based: data.thisWeek.analysedConversations, report: d };
      write(REP_KEY, reports);
    } catch (e) { toast(e.message); }
    renderWeekly(lang);
  }
  function renderWeekly(lang) {
    const now = weekStart(Date.now()), end = new Date(now + 6 * 864e5);
    $('#wk-range').textContent = `${new Date(now).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
    const key = `${lang}:${new Date(now).toISOString().slice(0, 10)}`, rep = reports[key];
    const cur = collect(lang, now, now + WEEK);
    const stale = rep && cur.an.length > rep.based;
    const list = (t, arr, cls) => arr?.length ? `<p class="sub-lab">${t}</p><ul class="wk-list ${cls}">${arr.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
    const btn = cur.an.length ? `<button class="btn ${rep ? 'quiet' : 'primary'} press wk-btn" id="wk-make">${rep ? (stale ? 'Update with new conversations' : 'Refresh report') : 'Create this week’s report'}</button>` : '';
    if (!rep) {
      $('#wk-body').innerHTML = (cur.an.length ? `<p class="pc-text">${cur.an.length} analysed conversation${cur.an.length > 1 ? 's' : ''} this week. Create a short report based on them.</p>` : empty('After this week’s first analysed conversation you can create a report.')) + btn;
    } else {
      const r = rep.report;
      $('#wk-body').innerHTML = `<p class="wk-head">${esc(r.headline)}</p>
        ${list('What improved', r.improved, 'up')}${list('Recurring grammar', r.recurring, 'rep')}${list('More natural', r.natural, 'nat')}
        ${r.vocabulary ? `<p class="sub-lab">Vocabulary</p><p class="pc-text">${esc(r.vocabulary)}</p>` : ''}
        ${r.speaking ? `<p class="sub-lab">Speaking</p><p class="pc-text">${esc(r.speaking)}</p>` : ''}
        <p class="pc-foot">Based on ${rep.based} analysed conversation${rep.based === 1 ? '' : 's'} · ${new Date(rep.at).toLocaleDateString('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</p>${btn}`;
    }
    $('#wk-make')?.addEventListener('click', () => makeReport(lang));
  }

  function status() {
    const el = $('#pg-status'); if (!el) return;
    const waiting = pending().filter(r => r.lang === ui.lang).length;
    el.textContent = busy ? 'Analysing your latest conversation…' : waiting ? `${waiting} conversation${waiting > 1 ? 's' : ''} waiting for analysis` : '';
    el.classList.toggle('busy', busy);
  }

  /* ---------- controls ---------- */
  $$('#pg-lang .seg-btn').forEach(b => b.addEventListener('click', () => { ui.lang = b.dataset.v; write(UI_KEY, ui); selDay = null; renderStats(); }));
  $$('#pg-period .seg-btn').forEach(b => b.addEventListener('click', () => { ui.period = b.dataset.v; write(UI_KEY, ui); render(); }));
  window.addEventListener('online', runQueue);
  setTimeout(runQueue, 3000);

  // a conversation shorter than MIN_SESSION was not saved: drop its transcript (and any analysis) so it leaves no trace
  function discard(id) {
    const n = transcripts.length; transcripts = transcripts.filter(r => r.id !== id);
    if (transcripts.length !== n) write(TR_KEY, transcripts);
    if (analysis[id]) { delete analysis[id]; write(AN_KEY, analysis); }
  }
  return { addUtterance, afterSession, discard, render, runQueue, sessionReview, get lang() { return ui.lang; },
    _debug: { weekData, collect, grammarPatterns, speakingMetrics, diversity } };
})();
window.Progress = Progress;
