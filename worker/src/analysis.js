// Post-session language analysis for "My Progress" (runs AFTER a conversation, never during it).
// Uses the free-tier text model (default gemini-3.8-flash) with structured JSON output.
// Input: only the user's own utterances (Gemini Live input transcription). Gemini's replies are never sent.

const GEN_URL = model => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

const LANG_NAME = { en: 'modern American English', lv: 'modern standard Latvian as spoken by native speakers in Latvia' };

export const GRAMMAR_CATEGORIES = ['verb_tenses', 'articles', 'prepositions', 'word_order', 'sentence_structure',
  'agreement', 'word_form', 'cases_endings', 'pronouns', 'other'];
export const NATURAL_TYPES = ['unnatural', 'too_formal', 'calque', 'better_alternative'];
export const STRUCTURES = ['past_simple', 'present_perfect', 'past_continuous', 'future', 'conditional', 'modal_verbs',
  'passive', 'relative_clause', 'subordinate_clause', 'comparatives', 'questions', 'reported_speech', 'imperative',
  'gerund_infinitive', 'phrasal_verbs', 'participles', 'reflexive_verbs', 'debitive', 'conjunctions'];

const SESSION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    grammar: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      category: { type: 'STRING', enum: GRAMMAR_CATEGORIES },
      pattern: { type: 'STRING' }, original: { type: 'STRING' }, corrected: { type: 'STRING' }, explanation: { type: 'STRING' }
    }, required: ['category', 'pattern', 'original', 'corrected', 'explanation'] } },
    natural: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      type: { type: 'STRING', enum: NATURAL_TYPES }, original: { type: 'STRING' }, natural: { type: 'STRING' }, note: { type: 'STRING' }
    }, required: ['type', 'original', 'natural', 'note'] } },
    structures: { type: 'ARRAY', items: { type: 'STRING', enum: STRUCTURES } }
  },
  required: ['grammar', 'natural', 'structures']
};

function sessionPrompt(lang, utterances, knownPatterns) {
  return `You are an expert ${LANG_NAME[lang]} linguist reviewing a learner's spontaneous SPOKEN conversation.
Below are ONLY the learner's own utterances, produced by automatic speech recognition (ASR) — the conversation partner's lines are not included.

Rules:
- Analyse only real grammar errors and genuinely unnatural phrasing. Casual spoken style, contractions, short answers, fillers (um, uh, nu, ē) and normal conversational ellipsis are NOT errors.
- Ignore punctuation, capitalisation and anything that is most likely an ASR mis-recognition rather than the learner's mistake.
- "original" must be copied EXACTLY (verbatim) from one utterance below; keep it to the relevant sentence or clause.
- "corrected" = the minimal correction. "natural" = how a native speaker would naturally say the same thing in casual conversation${lang === 'en' ? ' (modern American English)' : ' (natural modern Latvian)'}.
- "pattern" = a short, GENERAL English label for the underlying rule, so the same kind of mistake gets the same label every time. Name the rule, not the specific word (good: "past simple for completed past actions", "missing article before singular countable noun", "wrong case after preposition"; bad: "past simple after yesterday"). Several sentences with the same kind of mistake MUST share one label. If one of these existing labels fits, reuse it exactly: ${knownPatterns.length ? knownPatterns.map(p => JSON.stringify(p)).join(', ') : '(none yet)'}.
- "explanation" and "note": in Russian, at most 25 words, plain and friendly.
- natural.type: unnatural (correct but odd), too_formal (too formal for casual talk), calque (built on another language's model), better_alternative (fine, but a clearly more natural way exists).
- structures: list constructions the learner used CORRECTLY at least once.
- Report at most 8 grammar items and 6 natural items, most important first. If there is nothing to report, return empty arrays. Never invent problems.

Learner utterances:
${utterances.map((u, i) => `${i + 1}. ${u}`).join('\n')}`;
}

const REPORT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    headline: { type: 'STRING' },
    improved: { type: 'ARRAY', items: { type: 'STRING' } },
    recurring: { type: 'ARRAY', items: { type: 'STRING' } },
    natural: { type: 'ARRAY', items: { type: 'STRING' } },
    vocabulary: { type: 'STRING' },
    speaking: { type: 'STRING' }
  },
  required: ['headline', 'improved', 'recurring', 'natural', 'vocabulary', 'speaking']
};

function reportPrompt(lang, data) {
  return `Write a short weekly progress report for a learner of ${LANG_NAME[lang]}, in Russian.
Use ONLY the facts in the JSON below (computed from the learner's real conversations). Do not invent numbers, errors or improvements; if data is insufficient for a point, say so briefly. No advice, no exercises, no recommendations — only what changed.
- improved: ONLY concrete improvements proven by the data (thisWeek vs lastWeek numbers, or grammarSeenBeforeButNotThisWeek). Never list activity counts as improvements. If nothing is proven, return an empty list.
- recurring: grammar patterns from grammarThisWeek, with how many times; most frequent first.
- natural: phrases from naturalExpressionsThisWeek as "said → more natural".
- headline: the single most important concrete finding of the week, with a number if possible (not a greeting, not "here is your report").
Each list item: one short sentence (max 20 words). vocabulary and speaking: 1–2 sentences each, comparing with last week when data exists.

DATA:
${JSON.stringify(data)}`;
}

// Free-tier text models, tried in order (a busy/unavailable model falls through to the next one).
const modelsOf = env => (env.GEMINI_ANALYSIS_MODEL || 'gemini-3.6-flash,gemini-3.8-flash,gemini-3.5-flash-lite').split(',').map(s => s.trim()).filter(Boolean);
async function generate(env, prompt, schema) {
  let last; const trail = [];
  for (const model of modelsOf(env)) {
    const t0 = Date.now();
    try { return await generateWith(env, model, prompt, schema); }
    catch (e) { if (e.name === 'AbortError') { e.status = 504; e.detail = model + ': timeout'; }
      trail.push(`${model}: ${e.status || e.message} after ${Date.now() - t0} ms`); last = e;
      if (![429, 500, 503, 504].includes(e.status) && e.status !== 404) break; }
  }
  last.detail = trail.join(' | ') + ' || ' + (last.detail || '');
  throw last;
}
async function generateWith(env, model, prompt, schema) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 30000);   // a hung model falls through to the next one
  const r = await fetch(GEN_URL(model), {
    method: 'POST', signal: ctrl.signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2 }
    })
  });
  clearTimeout(timer);
  if (!r.ok) { const e = new Error('model_error'); e.status = r.status; e.detail = model + ': ' + (await r.text()).slice(0, 300); throw e; }
  const d = await r.json();
  const text = d?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
  return { model, out: JSON.parse(text) };
}

export async function analyzeSession(body, env) {
  const lang = body?.lang;
  if (!LANG_NAME[lang]) return { ok: false, error: 'unknown_language' };
  const utterances = (Array.isArray(body.utterances) ? body.utterances : []).map(u => String(u).trim()).filter(Boolean).slice(0, 300);
  if (!utterances.length) return { ok: false, error: 'empty' };
  if (utterances.join(' ').length > 24000) utterances.length = Math.max(1, Math.floor(utterances.length * 24000 / utterances.join(' ').length));
  const known = (Array.isArray(body.knownPatterns) ? body.knownPatterns : []).map(String).slice(0, 60);
  const { model, out } = await generate(env, sessionPrompt(lang, utterances, known), SESSION_SCHEMA);
  return { ok: true, model, ...out };
}

export async function weeklyReport(body, env) {
  const lang = body?.lang;
  if (!LANG_NAME[lang] || !body?.data) return { ok: false, error: 'bad_request' };
  const { model, out } = await generate(env, reportPrompt(lang, body.data), REPORT_SCHEMA);
  return { ok: true, model, ...out };
}
