// Asks Claude through the viewer's own Claude plan (the artifact `sample`
// capability). No API key, no separate bill: it counts toward normal usage.

import * as db from './db.js';

const SETTINGS_KEY = 'studynook.settings';
const MAX_INPUT_BYTES = 250_000; // the platform caps a request at 256 KiB of text

const DEFAULTS = {
  aboutMe: '',
  prefPlain: true,
  prefMnemonics: true,
  prefClinical: true,
  prefExam: true,
  prefOther: '',
  readHandwriting: true,
  voice0: 'airy',
  voice1: 'rounded',
};

let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { /* storage unavailable */ }

export const getSettings = () => ({ ...settings });

/** Load synced settings from the account (call after db.init()). */
export async function loadSettings() {
  try {
    const saved = await db.get('meta', 'settings');
    if (saved) settings = { ...DEFAULTS, ...saved };
    delete settings.id;
  } catch { /* keep local copy */ }
  return getSettings();
}

export async function saveSettings(patch) {
  settings = { ...settings, ...patch };
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
  try { await db.put('meta', { id: 'settings', ...settings }); } catch (e) { console.warn(e); }
  return getSettings();
}

/** Standing instructions shared by every feature, built from personalization settings. */
export function tutorSystem(extra = '') {
  const s = settings;
  const prefs = [];
  if (s.prefPlain) prefs.push('Explain in plain language first, then give the precise technical term.');
  if (s.prefMnemonics) prefs.push('Offer a mnemonic or memory trick when something must be memorized.');
  if (s.prefClinical) prefs.push('Connect concepts to real clinical or patient-care examples when it helps.');
  if (s.prefExam) prefs.push('Flag what is most likely to show up on an exam.');
  if (s.prefOther?.trim()) prefs.push(s.prefOther.trim());

  return [
    'You are a patient, encouraging study tutor inside a personal study app called StudyNook.',
    'Ground everything in the student\'s uploaded sources. If the sources do not cover something, say so clearly before adding general knowledge, and label that part as "Beyond your sources".',
    'Never invent facts, page numbers or quotes.',
    s.aboutMe?.trim() ? `About the student: ${s.aboutMe.trim()}` : '',
    prefs.length ? `How the student likes to learn:\n- ${prefs.join('\n- ')}` : '',
    extra,
  ].filter(Boolean).join('\n\n');
}

// ---------------- the Claude connection ----------------
let samplePromise;
export function getSample() {
  samplePromise ??= window.claude?.use
    ? Promise.race([window.claude.use('sample'), new Promise(r => setTimeout(() => r(null), 15000))]).catch(() => null)
    : Promise.resolve(null);
  return samplePromise;
}

export async function imageLimits() {
  const s = await getSample();
  if (!s) return null;
  try { return (await s.limits())?.images || null; } catch { return null; }
}

function friendly(e) {
  const code = e?.code;
  const err = new Error({
    not_granted: 'StudyNook needs your OK to use Claude. Reload the page and choose Allow when asked.',
    sampling_disabled: 'Claude isn\'t available for this account.',
    rate_limited: e?.reason === 'usage_limit'
      ? 'You\'ve reached your Claude usage limit for now. Your notes are safe; try again when it resets.'
      : 'Claude is busy with other requests from this page. Wait a moment and try again.',
    session_expired: 'Your Claude session expired. Sign in again, then retry.',
    prompt_too_large: 'Your active sources are too large for one request. Turn some off on the Sources tab and try again.',
    refused: 'Claude declined that request. Try rephrasing it.',
    empty_completion: 'Claude returned an empty answer. Try asking for less at once.',
    invalid_json: 'The answer came back in an unexpected format. Try again, or ask for fewer items.',
    image_rejected: 'One of the page images couldn\'t be read. Try a different file.',
    images_unavailable: 'Reading handwriting isn\'t available here.',
    cancelled: 'Stopped.',
  }[code] || 'Something went wrong reaching Claude. Try again in a moment.');
  err.code = code;
  err.partial = e?.text;
  return err;
}

const bytes = (s) => new TextEncoder().encode(s).length;

/**
 * Ask Claude.
 * @param {object} o
 * @param {string} o.system   standing instructions (sent as the first user turn)
 * @param {Array}  o.messages [{role, content: string}] ending on a user turn
 * @returns {Promise<{text: string, truncated: boolean}>}
 */
export async function callClaude({ system, messages, onText, signal, images, tier = 'default' }) {
  const sample = await getSample();
  if (!sample) {
    throw new Error('Claude isn\'t connected here. Open StudyNook inside Claude (claude.ai or the Claude app) to use AI features.');
  }
  const turns = messages.map(m => ({ role: m.role, content: String(m.content) }));
  turns[0] = { role: 'user', content: `${system}\n\n---\n\n${turns[0].content}` };
  const size = turns.reduce((n, t) => n + bytes(t.content), 0);
  if (size > MAX_INPUT_BYTES) {
    throw new Error(`Your active sources are about ${Math.round(size / 1000)} KB, over the ${MAX_INPUT_BYTES / 1000} KB Claude can read at once. Untick some on the Sources tab.`);
  }
  const input = turns.length === 1 ? turns[0].content : turns;
  const opts = { modelTier: tier, cache: false };
  if (onText) opts.onText = onText;
  if (signal) opts.signal = signal;
  if (images?.length) opts.images = images;
  try {
    const r = await sample(input, opts);
    return { text: r.text, truncated: !!r.truncated };
  } catch (e) {
    throw friendly(e);
  }
}

/** Plain text of a result. */
export const textOf = (r) => r.text;

/** Pull the first JSON array/object out of model text (tolerates ```json fences and chatter). */
export function extractJSON(text) {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const starts = [cleaned.indexOf('['), cleaned.indexOf('{')].filter(i => i >= 0);
  if (!starts.length) throw new Error('The response did not contain JSON.');
  const start = Math.min(...starts);
  const close = cleaned[start] === '[' ? ']' : '}';
  const end = cleaned.lastIndexOf(close);
  if (end <= start) throw new Error('The response was cut off. Try asking for fewer items.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/** Rough token estimate (about 4 characters per token for English). */
export const estimateTokens = (chars) => Math.round(chars / 4);
/** How many characters of sources fit in one request, leaving room for instructions. */
export const SOURCE_CHAR_BUDGET = 220_000;

/** Sources as plain tagged text. */
export function sourcesAsText(sources) {
  return sources.map((s, i) =>
    `<source index="${i + 1}" title="${s.name.replace(/"/g, "'")}">\n${s.text}\n</source>`).join('\n\n');
}
