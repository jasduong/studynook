import * as db from '../db.js';
import { callClaude, tutorSystem, sourcesAsText, textOf, extractJSON, getSettings, saveSettings } from '../claude.js';
import { $, $$, esc, showError, busy, fmtDate, download, slug, confirmAction, toast } from '../ui.js';
import { enabledSources } from './sources.js';

const HOSTS = ['Riley', 'Sam'];
const LENGTHS = {
  short: { label: 'Quick (~3 min)', words: 450 },
  medium: { label: 'Standard (~7 min)', words: 1000 },
  long: { label: 'Deep dive (~12 min)', words: 1700 },
};
const CLAUDE_VOICES = [
  { id: 'airy', name: 'Airy' },
  { id: 'rounded', name: 'Rounded' },
  { id: 'buttery', name: 'Buttery' },
  { id: 'glassy', name: 'Glassy' },
];
const RATES = [0.8, 0.9, 1, 1.1, 1.25, 1.5];

// ---------- Claude voices (tts capability) ----------
let ttsP;
const getTts = () => ttsP ??= (window.claude?.use
  ? Promise.race([window.claude.use('tts'), new Promise(r => setTimeout(() => r(null), 8000))]).catch(() => null)
  : Promise.resolve(null));

// One active player at a time; tts listeners are registered once and forwarded.
let active = null; // { onLine(id), onState(state) }
let wired = false;
async function wireTts(tts) {
  if (wired) return;
  wired = true;
  tts.onLine?.(({ id }) => active?.onLine(id));
  tts.onState?.(({ state }) => active?.onState(state));
}

// ---------- browser voices (fallback) ----------
const synth = window.speechSynthesis;
let browserPlayback = null;
function browserVoices() {
  const vs = synth ? synth.getVoices() : [];
  const en = vs.filter(v => /^en(-|_|$)/i.test(v.lang));
  return en.length ? en : vs;
}

export async function stopAll() {
  active = null;
  if (browserPlayback) browserPlayback.token = Symbol('stopped');
  browserPlayback = null;
  synth?.cancel();
  const tts = await getTts();
  try { tts?.stop(); } catch { /* ignore */ }
}

// ---------- generation ----------
async function generate(nb, { length, focus }) {
  const sources = await enabledSources(nb.id);
  if (!sources.length) throw new Error('Add or turn on at least one source first.');
  const words = LENGTHS[length].words;
  const prompt = `Write a lively two-host study podcast script about the sources below, about ${words} words total.
Hosts: ${HOSTS[0]} (curious, asks the questions a student would ask) and ${HOSTS[1]} (explains clearly, uses analogies and everyday examples).
${focus ? `Focus on: ${focus}` : 'Cover the most important ideas.'}
Style: natural spoken English, short turns (1–4 sentences), friendly. Open with a quick hook, walk through the key ideas in a logical order, pause to recap tricky parts, and end with a 3-point recap of what to remember.
Write for the ear: no Markdown, no bullet points, no stage directions, spell out abbreviations the first time.
Return ONLY a JSON array: [{"speaker": 0, "text": "..."}, {"speaker": 1, "text": "..."}]  (0 = ${HOSTS[0]}, 1 = ${HOSTS[1]})

${sourcesAsText(sources)}`;

  const r = await callClaude({
    system: tutorSystem('You write audio study scripts. Output valid JSON only.'),
    messages: [{ role: 'user', content: prompt }],
  });
  const lines = extractJSON(textOf(r))
    .filter(l => l && typeof l.text === 'string' && l.text.trim())
    .map(l => ({ speaker: Number(l.speaker) === 1 ? 1 : 0, text: l.text.trim().slice(0, 1900) }));
  if (!lines.length) throw new Error('The script came back empty. Try again.');
  return lines;
}

// ---------- view ----------
export async function renderAudio(view, nb, { refresh }) {
  await stopAll();
  const overviews = (await db.byNotebook('audio', nb.id)).sort((a, b) => b.at - a.at);
  const tts = await getTts();

  view.innerHTML = `
    <div class="stack">
      <div class="card">
        <h2>Audio overview</h2>
        <p class="muted small">Two hosts talk through your sources, podcast-style${tts ? ', read aloud in Claude\'s voices' : ', read aloud by your browser\'s voices'}. Make it once, then replay it as often as you like.</p>
        <div class="grid-2">
          <div class="field"><label for="aLen">Length</label>
            <select id="aLen">${Object.entries(LENGTHS).map(([k, v]) => `<option value="${k}" ${k === 'medium' ? 'selected' : ''}>${v.label}</option>`).join('')}</select></div>
          <div class="field"><label for="aFocus">Focus (optional)</label>
            <input type="text" id="aFocus" placeholder="e.g. the cardiac cycle" /></div>
        </div>
        <button class="btn btn-primary" id="genAudio" type="button">Create audio overview</button>
      </div>

      <div id="player"></div>

      ${overviews.length ? `
      <div class="card">
        <h2>Saved overviews</h2>
        <div class="saved-list">
          ${overviews.map(o => `<div class="saved-item" data-id="${esc(o.id)}">
            <span><strong>${esc(o.title)}</strong> <span class="muted small">· ${fmtDate(o.at)} · ${o.lines.length} lines</span></span>
            <button class="icon-btn del" type="button" aria-label="Delete" title="Delete">✕</button>
          </div>`).join('')}
        </div>
      </div>` : ''}
    </div>`;

  $('#genAudio', view).addEventListener('click', e => busy(e.currentTarget, 'Writing the script…', async () => {
    try {
      const length = $('#aLen', view).value;
      const focus = $('#aFocus', view).value.trim();
      const lines = await generate(nb, { length, focus });
      const ov = await db.put('audio', {
        id: db.uid(), notebookId: nb.id, at: Date.now(), lines,
        title: `${LENGTHS[length].label.split(' (')[0]}${focus ? `: ${focus.slice(0, 50)}` : ''}`,
      });
      await refresh();
      showPlayer(view, ov);
    } catch (err) { showError(err); }
  }));

  $$('.saved-item[data-id]', view).forEach(row => {
    const o = overviews.find(x => x.id === row.dataset.id);
    row.addEventListener('click', e => { if (!e.target.closest('.del')) showPlayer(view, o); });
    $('.del', row).addEventListener('click', async () => {
      if (!await confirmAction(`Delete "${o.title}"?`)) return;
      await stopAll();
      await db.del('audio', o.id);
      refresh();
    });
  });
}

async function showPlayer(view, ov) {
  await stopAll();
  const out = $('#player', view);
  if (!out) return;
  const tts = await getTts();
  const s = getSettings();
  const bVoices = tts ? [] : browserVoices();
  const canPlay = !!tts || (!!synth && bVoices.length > 0);

  const voiceOpts = (sel, i) => tts
    ? CLAUDE_VOICES.map(v => `<option value="${v.id}" ${v.id === sel ? 'selected' : ''}>${v.name}</option>`).join('')
    : bVoices.map((v, k) => `<option value="${esc(v.name)}" ${k === i ? 'selected' : ''}>${esc(v.name)}</option>`).join('');

  out.innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:12px">
        <h2 style="margin:0">${esc(ov.title)}</h2><span class="spacer"></span>
        <button class="btn btn-ghost btn-sm" id="dlScript" type="button">Save script</button>
      </div>
      ${canPlay ? `
      <div class="player">
        <button class="btn btn-primary" id="playBtn" type="button">▶ Play</button>
        <button class="btn" id="stopBtn" type="button">■ Stop</button>
        <label class="small muted" for="rate">Speed</label>
        <select id="rate" style="width:auto">${RATES.map(r => `<option value="${r}" ${r === (s.rate || 1) ? 'selected' : ''}>${r}×</option>`).join('')}</select>
      </div>
      <details style="margin-top:10px"><summary class="small muted">Voices</summary>
        <div class="grid-2" style="margin-top:8px">
          <div class="field"><label for="v0">${HOSTS[0]}</label><select id="v0">${voiceOpts(s.voice0, 0)}</select></div>
          <div class="field"><label for="v1">${HOSTS[1]}</label><select id="v1">${voiceOpts(s.voice1, 1)}</select></div>
        </div>
      </details>` : '<p class="notice">Read-aloud isn\'t available here, but you can read the script below.</p>'}
      <p class="small muted" style="margin:10px 0 0">Tip: click any line to start from there.</p>
      <div class="transcript" id="transcript" style="margin-top:8px">
        ${ov.lines.map((l, i) => `<div class="line s${l.speaker}" data-i="${i}"><div class="who">${HOSTS[l.speaker]}</div>${esc(l.text)}</div>`).join('')}
      </div>
    </div>`;
  out.scrollIntoView({ behavior: 'smooth', block: 'start' });

  $('#dlScript', out).addEventListener('click', () =>
    download(`${slug(ov.title)}-script.txt`, ov.lines.map(l => `${HOSTS[l.speaker]}: ${l.text}`).join('\n\n')));
  if (!canPlay) return;

  const playBtn = $('#playBtn', out);
  let state = 'idle'; // idle | speaking | paused

  const highlight = (i) => {
    $$('.line', out).forEach(el => el.classList.toggle('now', Number(el.dataset.i) === i));
    $(`.line[data-i="${i}"]`, out)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  const setLabel = () => { playBtn.textContent = state === 'speaking' ? '❚❚ Pause' : state === 'paused' ? '▶ Resume' : '▶ Play'; };
  const rate = () => Number($('#rate', out).value);

  ['#v0', '#v1', '#rate'].forEach(sel => $(sel, out).addEventListener('change', () => {
    if (tts) saveSettings({ voice0: $('#v0', out).value, voice1: $('#v1', out).value, rate: rate() });
    if (sel === '#rate' && tts && state !== 'idle') { try { tts.setRate(rate()); } catch { /* ignore */ } }
  }));

  // ----- Claude voices -----
  async function playClaude(from) {
    await stopAll();
    await wireTts(tts);
    active = {
      onLine: (id) => highlight(Number(id)),
      onState: (st) => {
        state = st === 'speaking' ? 'speaking' : st === 'paused' ? 'paused' : 'idle';
        if (state === 'idle') highlight(-1);
        setLabel();
      },
    };
    state = 'speaking';
    setLabel();
    highlight(from);
    try { tts.setRate?.(rate()); } catch { /* ignore */ }
    const lines = ov.lines.slice(from).map((l, k) => ({
      text: l.text, voice: $(`#v${l.speaker}`, out).value, language: 'en', id: String(from + k),
    }));
    try {
      await tts.speak(lines);
    } catch (e) {
      if (e?.code === 'not_granted') toast('Read-aloud is turned off for StudyNook in your Claude settings.', { error: true });
      else if (e?.code === 'rate_limited') toast('Read-aloud is busy. Try again in a moment.', { error: true });
    }
  }

  // ----- browser voices (fallback) -----
  function playBrowser(from) {
    if (browserPlayback) browserPlayback.token = Symbol('stopped');
    synth.cancel();
    const token = Symbol('play');
    browserPlayback = { token, paused: false };
    state = 'speaking';
    setLabel();
    const speakLine = (i) => {
      if (!browserPlayback || browserPlayback.token !== token) return;
      if (i >= ov.lines.length) { browserPlayback = null; state = 'idle'; highlight(-1); setLabel(); return; }
      highlight(i);
      const line = ov.lines[i];
      const u = new SpeechSynthesisUtterance(line.text);
      const v = bVoices.find(x => x.name === $(`#v${line.speaker}`, out).value);
      if (v) { u.voice = v; u.lang = v.lang; }
      u.rate = rate();
      u.onend = () => speakLine(i + 1);
      synth.speak(u);
    };
    speakLine(from);
  }

  const play = (from) => (tts ? playClaude(from) : playBrowser(from));

  playBtn.addEventListener('click', async () => {
    if (state === 'idle') return play(0);
    if (tts) {
      if (state === 'speaking') tts.pause(); else tts.resume();
    } else if (state === 'speaking') { synth.pause(); state = 'paused'; setLabel(); }
    else { synth.resume(); state = 'speaking'; setLabel(); }
  });
  $('#stopBtn', out).addEventListener('click', async () => { await stopAll(); state = 'idle'; highlight(-1); setLabel(); });
  $$('.line', out).forEach(el => el.addEventListener('click', () => play(Number(el.dataset.i))));
}

document.addEventListener('studynook:navigate', () => { stopAll(); });
