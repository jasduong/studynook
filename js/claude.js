// Calls the Claude Messages API straight from the browser with the user's own key.
// The key is kept in localStorage on this device only.

const SETTINGS_KEY = 'studynook.settings';
const API_URL = 'https://api.anthropic.com/v1/messages';

const DEFAULTS = {
  apiKey: '',
  model: 'claude-sonnet-5-5',
  aboutMe: '',
  prefPlain: true,
  prefMnemonics: true,
  prefClinical: true,
  prefExam: true,
  prefOther: '',
};

export function getSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(patch) {
  const next = { ...getSettings(), ...patch };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

/** System prompt shared by every feature, built from the user's personalization settings. */
export function tutorSystem(extra = '') {
  const s = getSettings();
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

function friendlyError(status, message = '') {
  if (status === 401) return 'Your API key was rejected. Check it in Settings.';
  if (status === 403) return 'This API key does not have permission for that request.';
  if (status === 404) return `Model not found. Try another model in Settings. ${message}`;
  if (status === 429) return 'Rate limit or spending limit reached. Wait a moment, or check your Anthropic Console billing.';
  if (status === 413 || /too long|too many tokens|context/i.test(message)) return 'Your selected sources are too large for one request. Turn some off on the Sources tab and try again.';
  if (status >= 500) return 'Claude is temporarily unavailable. Try again in a minute.';
  return message || `Request failed (${status}).`;
}

/**
 * @param {object} opts
 * @param {string|Array} opts.system
 * @param {Array} opts.messages
 * @param {number} [opts.maxTokens]
 * @returns {Promise<object>} raw API response
 */
export async function callClaude({ system, messages, maxTokens = 4096, signal }) {
  const s = getSettings();
  if (!s.apiKey) {
    const err = new Error('Add your Claude API key in Settings first.');
    err.needsKey = true;
    throw err;
  }
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': s.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({ model: s.model, max_tokens: maxTokens, system, messages }),
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('Could not reach the Claude API. Check your internet connection.');
  }
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json())?.error?.message || ''; } catch { /* ignore */ }
    throw new Error(friendlyError(res.status, msg));
  }
  const data = await res.json();
  if (data.stop_reason === 'max_tokens') data._truncated = true;
  return data;
}

/** Plain text of a response. */
export const textOf = (data) => (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');

/** Pull the first JSON array/object out of model text (tolerates ```json fences and chatter). */
export function extractJSON(text) {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const starts = [cleaned.indexOf('['), cleaned.indexOf('{')].filter(i => i >= 0);
  if (!starts.length) throw new Error('The response did not contain JSON.');
  const start = Math.min(...starts);
  const open = cleaned[start];
  const close = open === '[' ? ']' : '}';
  const end = cleaned.lastIndexOf(close);
  if (end <= start) throw new Error('The response JSON was cut off. Try asking for fewer items.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/** Rough token estimate (≈4 characters per token for English). */
export const estimateTokens = (chars) => Math.round(chars / 4);

/** Sources as plain tagged text, for generators that don't need citations. */
export function sourcesAsText(sources) {
  return sources.map((s, i) =>
    `<source index="${i + 1}" title="${s.name.replace(/"/g, "'")}">\n${s.text}\n</source>`).join('\n\n');
}

/** Sources as citation-enabled document blocks, with prompt caching on the last one. */
export function sourcesAsDocuments(sources) {
  return sources.map((s, i) => {
    const block = {
      type: 'document',
      source: { type: 'text', media_type: 'text/plain', data: s.text || ' ' },
      title: s.name,
      citations: { enabled: true },
    };
    if (i === sources.length - 1) block.cache_control = { type: 'ephemeral' };
    return block;
  });
}
