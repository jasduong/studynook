import * as db from '../db.js';
import { callClaude, tutorSystem, sourcesAsText, textOf, extractJSON } from '../claude.js';
import { $, $$, esc, showError, busy, fmtDate, download, slug, confirmAction } from '../ui.js';
import { enabledSources } from './sources.js';

const HOSTS = ['Riley', 'Sam'];
const LENGTHS = {
  short: { label: 'Quick (~3 min)', words: 450 },
  medium: { label: 'Standard (~7 min)', words: 1000 },
  long: { label: 'Deep dive (~12 min)', words: 1700 },
};
const VOICE_PREF_KEY = 'studynook.voices';

// ---------- speech ----------
const synth = window.speechSynthesis;
let playback = null; // { token, script, index, paused }

function englishVoices() {
  const vs = synth ? synth.getVoices() : [];
  const en = vs.filter(v => /^en(-|_|$)/i.test(v.lang));
  const list = en.length ? en : vs;
  // Prefer higher-quality voices first.
  const score = v => (/natural|neural|premium|enhanced|google|samantha|daniel|aria|jenny|guy/i.test(v.name) ? 0 : 1) + (v.localService ? 0 : -0.1);
  return list.sort((a, b) => score(a) - score(b));
}

function waitForVoices() {
  return new Promise(resolve => {
    if (!synth) return resolve([]);
    const now = englishVoices();
    if (now.length) return resolve(now);
    const done = () => resolve(englishVoices());
    synth.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

function savedVoices() {
  try { return JSON.parse(localStorage.getItem(VOICE_PREF_KEY) || '{}'); } catch { return {}; }
}

function stop() {
  if (playback) playback.token = Symbol('stopped');
  playback = null;
  synth?.cancel();
}

/** Split a line into sentence-sized chunks (long utterances get cut off in some browsers). */
function chunks(text) {
  const parts = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [text];
  const out = [];
  let buf = '';
  for (const p of parts) {
    if ((buf + p).length > 220 && buf) { out.push(buf.trim()); buf = ''; }
    buf += p;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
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

  const data = await callClaude({
    system: tutorSystem('You write audio study scripts. Output valid JSON only.'),
    messages: [{ role: 'user', content: prompt }],
    maxTokens: Math.round(words * 2.2) + 800,
  });
  const lines = extractJSON(textOf(data))
    .filter(l => l && typeof l.text === 'string' && l.text.trim())
    .map(l => ({ speaker: Number(l.speaker) === 1 ? 1 : 0, text: l.text.trim() }));
  if (!lines.length) throw new Error('The script came back empty. Try again.');
  return lines;
}

// ---------- view ----------
export async function renderAudio(view, nb, { refresh }) {
  stop();
  const overviews = (await db.byNotebook('audio', nb.id)).sort((a, b) => b.at - a.at);

  view.innerHTML = `
    <div class="stack">
      ${synth ? '' : '<p class="notice">This browser can\'t read text aloud. Try Chrome, Edge or Safari. You can still generate and read the script.</p>'}
      <div class="card">
        <h2>Audio overview</h2>
        <p class="muted small">Two hosts talk through your sources, podcast-style. It's read aloud by your browser's built-in voices, so it's free and works offline once made.</p>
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
          ${overviews.map(o => `<div class="saved-item" data-id="${o.id}">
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
      if (!confirmAction(`Delete "${o.title}"?`)) return;
      stop();
      await db.del('audio', o.id);
      refresh();
    });
  });
}

async function showPlayer(view, ov) {
  stop();
  const out = $('#player', view);
  if (!out) return;
  const voices = await waitForVoices();
  const pref = savedVoices();
  const pick = (i) => {
    const want = pref[i];
    if (want && voices.some(v => v.name === want)) return want;
    return voices[i]?.name || voices[0]?.name || '';
  };
  const voiceOpts = sel => voices.map(v => `<option value="${esc(v.name)}" ${v.name === sel ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('');

  out.innerHTML = `
    <div class="card">
      <div class="row" style="margin-bottom:12px">
        <h2 style="margin:0">${esc(ov.title)}</h2><span class="spacer"></span>
        <button class="btn btn-ghost btn-sm" id="dlScript" type="button">Download script</button>
      </div>
      ${synth && voices.length ? `
      <div class="player">
        <button class="btn btn-primary" id="playBtn" type="button">▶ Play</button>
        <button class="btn" id="stopBtn" type="button">■ Stop</button>
        <label class="small muted" for="rate">Speed</label>
        <select id="rate" style="width:auto">${[0.8, 0.9, 1, 1.1, 1.25, 1.5].map(r => `<option value="${r}" ${r === (pref.rate || 1) ? 'selected' : ''}>${r}×</option>`).join('')}</select>
      </div>
      <details style="margin-top:10px"><summary class="small muted">Voices</summary>
        <div class="grid-2" style="margin-top:8px">
          <div class="field"><label for="v0">${HOSTS[0]}</label><select id="v0">${voiceOpts(pick(0))}</select></div>
          <div class="field"><label for="v1">${HOSTS[1]}</label><select id="v1">${voiceOpts(pick(1))}</select></div>
        </div>
        <p class="hint">Tip: on Mac, add better voices in System Settings → Accessibility → Spoken Content. Chrome and Edge include natural-sounding online voices.</p>
      </details>` : ''}
      <div class="transcript" id="transcript" style="margin-top:14px">
        ${ov.lines.map((l, i) => `<div class="line s${l.speaker}" data-i="${i}"><div class="who">${HOSTS[l.speaker]}</div>${esc(l.text)}</div>`).join('')}
      </div>
    </div>`;
  out.scrollIntoView({ behavior: 'smooth', block: 'start' });

  $('#dlScript', out).addEventListener('click', () =>
    download(`${slug(ov.title)}-script.txt`, ov.lines.map(l => `${HOSTS[l.speaker]}: ${l.text}`).join('\n\n')));

  if (!synth || !voices.length) return;

  const playBtn = $('#playBtn', out);
  const rememberVoices = () => localStorage.setItem(VOICE_PREF_KEY, JSON.stringify({
    0: $('#v0', out).value, 1: $('#v1', out).value, rate: Number($('#rate', out).value),
  }));
  ['#v0', '#v1', '#rate'].forEach(s => $(s, out).addEventListener('change', rememberVoices));

  function highlight(i) {
    $$('.line', out).forEach(el => el.classList.toggle('now', Number(el.dataset.i) === i));
    const el = $(`.line[data-i="${i}"]`, out);
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function setPlayLabel() {
    playBtn.textContent = !playback ? '▶ Play' : playback.paused ? '▶ Resume' : '❚❚ Pause';
  }

  function playFrom(index) {
    stop();
    const token = Symbol('play');
    playback = { token, index, paused: false };
    setPlayLabel();
    speakLine(index, token);
  }

  function speakLine(i, token) {
    if (!playback || playback.token !== token) return;
    if (i >= ov.lines.length) { stop(); highlight(-1); setPlayLabel(); return; }
    playback.index = i;
    highlight(i);
    const line = ov.lines[i];
    const voice = voices.find(v => v.name === $(`#v${line.speaker}`, out).value);
    const rate = Number($('#rate', out).value);
    const parts = chunks(line.text);
    let k = 0;
    const next = () => {
      if (!playback || playback.token !== token) return;
      if (k >= parts.length) return speakLine(i + 1, token);
      const u = new SpeechSynthesisUtterance(parts[k++]);
      if (voice) { u.voice = voice; u.lang = voice.lang; }
      u.rate = rate;
      u.pitch = line.speaker === 1 ? 0.95 : 1.05; // a little contrast even if voices match
      u.onend = next;
      u.onerror = (e) => { if (e.error !== 'interrupted' && e.error !== 'canceled') next(); };
      synth.speak(u);
    };
    next();
  }

  playBtn.addEventListener('click', () => {
    if (!playback) return playFrom(playback?.index ?? 0);
    if (playback.paused) { synth.resume(); playback.paused = false; }
    else { synth.pause(); playback.paused = true; }
    setPlayLabel();
  });
  $('#stopBtn', out).addEventListener('click', () => { stop(); highlight(-1); setPlayLabel(); });
  $$('.line', out).forEach(el => el.addEventListener('click', () => playFrom(Number(el.dataset.i))));
}

// Stop talking if the user navigates away or closes the tab.
window.addEventListener('beforeunload', stop);
document.addEventListener('studynook:navigate', stop);
