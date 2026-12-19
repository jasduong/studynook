import * as db from '../db.js';
import { callClaude, tutorSystem, sourcesAsText } from '../claude.js';
import { $, $$, esc, md, showError, confirmAction } from '../ui.js';
import { enabledSources } from './sources.js';

const HISTORY_TURNS = 8; // past exchanges sent with each question
const MAX_SAVED = 60;    // messages kept per notebook
const MARK = '===QUOTES===';

const SUGGESTIONS = [
  'Summarize the main ideas in simple terms',
  'What are the 10 terms I most need to know?',
  'Explain the hardest concept here like I\'m new to it',
  'What would a professor most likely test from this?',
];

const norm = (s) => s.toLowerCase().replace(/[“”"‘’'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Split "answer … ===QUOTES=== [json]" and check every quote against the sources. */
function parseAnswer(raw, sources) {
  const i = raw.indexOf(MARK);
  let text = (i >= 0 ? raw.slice(0, i) : raw).trim();
  let quotes = [];
  if (i >= 0) {
    try {
      const j = raw.slice(i + MARK.length);
      quotes = JSON.parse(j.slice(j.indexOf('['), j.lastIndexOf(']') + 1));
    } catch { quotes = []; }
  }
  const haystacks = sources.map(s => ({ name: s.name, text: norm(s.text) }));
  const cites = [];
  const map = {};
  for (const q of Array.isArray(quotes) ? quotes : []) {
    const n = Number(q.n);
    const quote = String(q.quote || '').trim();
    if (!n || !quote || map[n]) continue;
    const nq = norm(quote);
    const hit = haystacks.find(h => h.text.includes(nq)) ||
      (nq.length > 40 ? haystacks.find(h => h.text.includes(nq.slice(0, 40))) : null);
    map[n] = cites.length + 1;
    cites.push({ title: hit?.name || String(q.source || 'Source'), quote, verified: !!hit });
  }
  text = text.replace(/\[(\d+)\]/g, (m, n) => (map[n] ? `⟦${map[n]}⟧` : ''))
    .replace(/(⟦\d+⟧)(\1)+/g, '$1').replace(/\s+(⟦\d+⟧)/g, '$1');
  return { text, citations: cites };
}

async function renderMessage(m) {
  if (m.role === 'user') return `<div class="msg user">${esc(m.text).replace(/\n/g, '<br>')}</div>`;
  let html = await md(m.text);
  html = html.replace(/⟦(\d+)⟧/g, (_, n) => `<button class="cite" data-n="${n}" type="button" title="Show source">${n}</button>`);
  const cites = m.citations?.length ? `
    <details class="cites">
      <summary>${m.citations.length} source quote${m.citations.length > 1 ? 's' : ''}</summary>
      <ol>${m.citations.map((c, i) => `<li data-n="${i + 1}"><strong>${esc(c.title)}</strong>: <q>${esc(c.quote.length > 400 ? c.quote.slice(0, 400) + '…' : c.quote)}</q>${c.verified === false ? ' <span class="pill warn" title="This exact wording wasn\'t found in your sources. Double-check it.">not found word for word</span>' : ''}</li>`).join('')}</ol>
    </details>` : '';
  return `<div class="msg assistant"><div class="prose">${html}</div>${cites}</div>`;
}

export async function renderChat(view, nb) {
  const chat = (await db.get('chats', nb.id)) || { notebookId: nb.id, messages: [] };
  const sources = await enabledSources(nb.id);

  view.innerHTML = `
    <div class="row no-print" style="margin-bottom:12px">
      <span class="muted small">Answers come from your ${sources.length} active source${sources.length === 1 ? '' : 's'}, with numbered quotes you can check.</span>
      <span class="spacer"></span>
      ${chat.messages.length ? '<button class="btn btn-ghost btn-sm" id="clearChat" type="button">Clear chat</button>' : ''}
    </div>
    <div class="chat" id="chatLog"></div>
    <div class="composer no-print">
      <div class="card">
        <textarea id="chatInput" rows="1" placeholder="${sources.length ? 'Ask anything about your sources…' : 'Add sources first (Sources tab)'}" ${sources.length ? '' : 'disabled'}></textarea>
        <button class="btn btn-primary" id="sendBtn" type="button" ${sources.length ? '' : 'disabled'}>Ask</button>
      </div>
    </div>`;

  const log = $('#chatLog', view);
  const input = $('#chatInput', view);
  const send = $('#sendBtn', view);
  let ctl = null;

  async function paint() {
    if (!chat.messages.length) {
      log.innerHTML = sources.length ? `
        <div class="empty"><h2>Ask your notes anything</h2><p>Try one of these:</p>
          <div class="suggest" style="justify-content:center">${SUGGESTIONS.map(s => `<button type="button">${esc(s)}</button>`).join('')}</div>
        </div>` : `<div class="empty card"><h2>No active sources</h2><p>Upload or turn on sources in the Sources tab, then come back to chat.</p></div>`;
      $$('.suggest button', log).forEach(b => b.addEventListener('click', () => { input.value = b.textContent; ask(); }));
      return;
    }
    log.innerHTML = (await Promise.all(chat.messages.map(renderMessage))).join('');
    wireCites();
  }

  function wireCites() {
    $$('.msg.assistant', log).forEach(msg => {
      $$('.cite', msg).forEach(btn => btn.addEventListener('click', () => {
        const details = $('.cites', msg);
        if (!details) return;
        details.open = true;
        const li = $(`li[data-n="${btn.dataset.n}"]`, details);
        li?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        li?.classList.add('flash');
        setTimeout(() => li?.classList.remove('flash'), 1500);
      }));
    });
  }

  async function ask() {
    const question = input.value.trim();
    if (!question || ctl) return;
    input.value = '';
    autosize();
    chat.messages.push({ role: 'user', text: question, at: Date.now() });
    await paint();
    log.insertAdjacentHTML('beforeend', '<div class="msg assistant" id="typing"><span class="typing"><i></i><i></i><i></i></span> <span class="muted small">Thinking…</span></div>');
    const bubble = $('#typing', log);
    bubble.scrollIntoView({ behavior: 'smooth', block: 'end' });
    ctl = new AbortController();
    send.textContent = 'Stop';

    const rules = tutorSystem(`Answer the student's questions using ONLY the sources below (unless you clearly label something "Beyond your sources"). Use short paragraphs, bullet points and **bold** key terms, in Markdown.
Cite your sources: after each claim that comes from them, put a number in square brackets like [1].
After your answer, write a line containing exactly ${MARK} and then a JSON array giving each number's evidence:
[{"n": 1, "source": "<source title>", "quote": "<an exact sentence or phrase copied word for word from that source, under 40 words>"}]
Quotes must be copied exactly, never paraphrased.

SOURCES:
${sourcesAsText(sources)}`);

    try {
      let recent = chat.messages.slice(-(HISTORY_TURNS * 2 + 1));
      while (recent.length && recent[0].role !== 'user') recent = recent.slice(1);
      const messages = recent.map(m => ({ role: m.role, content: m.text.replace(/⟦\d+⟧/g, '') }));
      messages.unshift({ role: 'user', content: 'Here are my sources and how I like to learn. I will ask questions next.' });

      const r = await callClaude({
        system: rules,
        messages,
        signal: ctl.signal,
        onText: ({ text }) => {
          const visible = text.split(MARK)[0].replace(/\[(\d+)\]/g, '');
          bubble.textContent = visible;
        },
      });
      const answer = parseAnswer(r.text, sources);
      if (r.truncated) answer.text += '\n\n_(Answer was cut off. Ask me to continue.)_';
      chat.messages.push({ role: 'assistant', ...answer, at: Date.now() });
      chat.messages = chat.messages.slice(-MAX_SAVED);
      await db.put('chats', chat);
    } catch (e) {
      chat.messages.pop(); // drop the unanswered question
      input.value = question;
      if (e.code !== 'cancelled') showError(e);
    } finally {
      ctl = null;
      send.textContent = 'Ask';
      await paint();
      log.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      input.focus();
    }
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(180, input.scrollHeight) + 'px';
  }

  send.addEventListener('click', () => (ctl ? ctl.abort() : ask()));
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); }
  });
  $('#clearChat', view)?.addEventListener('click', async () => {
    if (!await confirmAction('Clear this chat history?', 'Clear')) return;
    await db.del('chats', nb.id);
    renderChat(view, nb);
  });

  await paint();
}
