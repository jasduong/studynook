// Small DOM + formatting helpers shared by every view.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(str = '') {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer;
export function toast(message, { error = false, ms = 3200 } = {}) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', error);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), error ? ms + 2500 : ms);
}

/** Show an error; if it's a missing-key error, open Settings. */
export function showError(err) {
  console.error(err);
  toast(err.message || String(err), { error: true });
  if (err.needsKey) document.dispatchEvent(new CustomEvent('open-settings'));
}

/** Disable a button and show a spinner while an async task runs. */
export async function busy(button, label, fn) {
  const original = button.innerHTML;
  button.disabled = true;
  button.innerHTML = `<span class="spinner"></span> ${esc(label)}`;
  try {
    return await fn();
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.innerHTML = original;
    }
  }
}

// ---- Markdown (lazy-loaded from a CDN, sanitized) ----
let mdLib;
async function loadMd() {
  if (mdLib !== undefined) return mdLib;
  try {
    const [{ marked }, purify] = await Promise.all([
      import('https://cdn.jsdelivr.net/npm/marked@18.4.2/lib/marked.esm.js'),
      import('https://cdn.jsdelivr.net/npm/dompurify@3.5.1/dist/purify.es.mjs'),
    ]);
    mdLib = { marked, DOMPurify: purify.default };
  } catch (e) {
    console.warn('Markdown library failed to load; showing plain text.', e);
    mdLib = null;
  }
  return mdLib;
}

export async function md(text = '') {
  const lib = await loadMd();
  if (!lib) return `<p>${esc(text).replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br>')}</p>`;
  return lib.DOMPurify.sanitize(lib.marked.parse(text));
}

// ---- Formatting ----
export function fmtDate(ts) {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
export function fmtNum(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
}

export function download(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function slug(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'studynook';
}

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function confirmAction(message) {
  return window.confirm(message);
}
