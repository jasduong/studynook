import * as db from '../db.js';
import { callClaude, tutorSystem, sourcesAsDocuments } from '../claude.js';
import { $, $$, esc, md, showError, confirmAction } from '../ui.js';
import { enabledSources } from './sources.js';

const HISTORY_TURNS = 8; // past exchanges sent with each question

const SUGGESTIONS = [
  'Summarize the main ideas in simple terms',
  'What are the 10 terms I most need to know?',
  'Explain the hardest concept here like I\'m new to it',
  'What would a professor most likely test from this?',
];

/** Turn citation-bearing content blocks into text with ⟦n⟧ markers + a citation list. */
function collectAnswer(data, sources) {
  const cites = [];
  const key = c => `${c.document_index}|${c.cited_text}`;
  let text = '';
  for (const block of data.content || []) {
    if (block.type !== 'text') continue;
    text += block.text;
    for (const c of block.citations || []) {
      let n = cites.findIndex(x => x.key === key(c)) + 1;
      if (!n) {
        cites.push({
          key: key(c),
          title: c.document_title || sources[c.document_index]?.name || 'Source',
          quote: (c.cited_text || '').trim(),
        });
        n = cites.length;
      }
      text += `⟦${n}⟧`;
    }
  }
  // Collapse repeated markers like ⟦1⟧⟦1⟧ and tidy spacing before them.
  text = text.replace(/(⟦\d+⟧)(\1)+/g, '$1').replace(/\s+(⟦\d+⟧)/g, '$1');
  return { text, citations: cites.map(({ key: _k, ...rest }) => rest) };
}

async function renderMessage(m) {
  if (m.role === 'user') return `<div class="msg user">${esc(m.text).replace(/\n/g, '<br>')}</div>`;
  let html = await md(m.text);
  html = html.replace(/⟦(\d+)⟧/g, (_, n) => `<button class="cite" data-n="${n}" type="button" title="Show source">${n}</button>`);
  const cites = m.citations?.length ? `
    <details class="cites">
      <summary>${m.citations.length} source quote${m.citations.length > 1 ? 's' : ''}</summary>
      <ol>${m.citations.map((c, i) => `<li data-n="${i + 1}"><strong>${esc(c.title)}</strong>: <q>${esc(c.quote.length > 400 ? c.quote.slice(0, 400) + '…' : c.quote)}</q></li>`).join('')}</ol>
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
    if (!question || send.disabled) return;
    input.value = '';
    autosize();
    chat.messages.push({ role: 'user', text: question, at: Date.now() });
    await paint();
    log.insertAdjacentHTML('beforeend', '<div class="msg assistant" id="typing"><span class="typing"><i></i><i></i><i></i></span></div>');
    $('#typing', log).scrollIntoView({ behavior: 'smooth', block: 'end' });
    send.disabled = true;

    try {
      // Keep a window of recent turns; documents always ride on the first user turn of the window.
      let recent = chat.messages.slice(-(HISTORY_TURNS * 2 + 1));
      while (recent.length && recent[0].role !== 'user') recent = recent.slice(1);
      const messages = recent.map((m, i) => {
        const plain = m.text.replace(/⟦\d+⟧/g, '');
        if (i === 0) return { role: 'user', content: [...sourcesAsDocuments(sources), { type: 'text', text: plain }] };
        return { role: m.role, content: plain };
      });

      const data = await callClaude({
        system: tutorSystem('Answer the student\'s question using the attached documents and cite them. Use short paragraphs, bullet points and bold key terms. Use Markdown.'),
        messages,
        maxTokens: 2500,
      });
      const answer = collectAnswer(data, sources);
      if (data._truncated) answer.text += '\n\n_(Answer was cut off. Ask me to continue.)_';
      chat.messages.push({ role: 'assistant', ...answer, at: Date.now() });
      await db.put('chats', chat);
    } catch (e) {
      chat.messages.pop(); // drop the unanswered question
      input.value = question;
      showError(e);
    } finally {
      send.disabled = false;
      await paint();
      log.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      input.focus();
    }
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(180, input.scrollHeight) + 'px';
  }

  send.addEventListener('click', ask);
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); }
  });
  $('#clearChat', view)?.addEventListener('click', async () => {
    if (!confirmAction('Clear this chat history?')) return;
    await db.del('chats', nb.id);
    renderChat(view, nb);
  });

  await paint();
}
