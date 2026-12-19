import * as db from '../db.js';
import { callClaude, tutorSystem, sourcesAsText, textOf } from '../claude.js';
import { $, $$, esc, md, toast, showError, busy, fmtDate, download, slug, confirmAction } from '../ui.js';
import { enabledSources } from './sources.js';

const TYPES = {
  guide: {
    name: 'Study guide', desc: 'Big picture, key concepts, checks',
    prompt: 'Write a complete study guide: a 3–4 sentence overview, then sections for each major concept (explanation, key terms in bold, a quick example), common mix-ups, and 5 self-check questions with answers at the end.',
  },
  terms: {
    name: 'Key terms', desc: 'Glossary table to memorize',
    prompt: 'Make a glossary of every important term as a Markdown table with columns: Term | Plain-English meaning | Example or memory hook. Group rows under ## headings by topic.',
  },
  outline: {
    name: 'Outline', desc: 'Hierarchical notes',
    prompt: 'Write a clean hierarchical outline of the material (nested bullet points), the way a top student would take notes. Bold the key terms.',
  },
  cram: {
    name: 'Cram sheet', desc: 'One page, night before',
    prompt: 'Write a one-page cram sheet for the night before the exam: the highest-yield facts only, as tight bullets and small tables. Include a "Don\'t confuse" section and a few mnemonics.',
  },
  compare: {
    name: 'Compare tables', desc: 'Side-by-side look-alikes',
    prompt: 'Find the concepts in this material that students commonly confuse and build side-by-side comparison tables for them (Markdown tables), each with a one-line "how to tell them apart".',
  },
  custom: {
    name: 'Custom', desc: 'You write the instructions',
    prompt: '',
  },
};

export async function renderGuides(view, nb, { refresh }) {
  const guides = (await db.byNotebook('guides', nb.id)).sort((a, b) => b.at - a.at);
  let type = 'guide';

  view.innerHTML = `
    <div class="stack">
      <div class="card no-print">
        <h2>Create a study guide</h2>
        <div class="type-grid" id="types">
          ${Object.entries(TYPES).map(([k, t]) => `<button class="type-opt" data-k="${k}" aria-pressed="${k === type}" type="button"><b>${t.name}</b><span>${t.desc}</span></button>`).join('')}
        </div>
        <div class="field" style="margin-top:14px">
          <label for="gFocus" id="gFocusLabel">Focus (optional)</label>
          <textarea id="gFocus" rows="2" placeholder="e.g. Only chapters 5–6, or the endocrine system"></textarea>
        </div>
        <button class="btn btn-primary" id="genGuide" type="button">Create</button>
      </div>

      <div id="guideOut"></div>

      ${guides.length ? `
      <div class="card no-print">
        <h2>Saved</h2>
        <div class="saved-list">
          ${guides.map(g => `<div class="saved-item" data-id="${g.id}">
            <span><strong>${esc(g.title)}</strong> <span class="muted small">· ${fmtDate(g.at)}</span></span>
            <button class="icon-btn del" type="button" aria-label="Delete" title="Delete">✕</button>
          </div>`).join('')}
        </div>
      </div>` : ''}
    </div>`;

  const focus = $('#gFocus', view);
  $$('.type-opt', view).forEach(b => b.addEventListener('click', () => {
    type = b.dataset.k;
    $$('.type-opt', view).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    $('#gFocusLabel', view).textContent = type === 'custom' ? 'What should I make?' : 'Focus (optional)';
    focus.placeholder = type === 'custom' ? 'e.g. A step-by-step walkthrough of how an action potential travels, with an analogy' : 'e.g. Only chapters 5–6, or the endocrine system';
  }));

  $('#genGuide', view).addEventListener('click', e => busy(e.currentTarget, 'Writing…', async () => {
    try {
      const sources = await enabledSources(nb.id);
      if (!sources.length) throw new Error('Add or turn on at least one source first.');
      const f = focus.value.trim();
      if (type === 'custom' && !f) throw new Error('Tell me what to make in the box first.');
      const instructions = type === 'custom' ? f : `${TYPES[type].prompt}${f ? `\nFocus on: ${f}` : ''}`;
      const data = await callClaude({
        system: tutorSystem('Write in clean Markdown with ## headings. Do not add a preamble; start with the content.'),
        messages: [{ role: 'user', content: `${instructions}\n\n${sourcesAsText(sources)}` }],
        maxTokens: 8000,
      });
      let body = textOf(data).trim();
      if (data._truncated) body += '\n\n_(This guide hit the length limit. Narrow the focus for a complete version.)_';
      const title = `${TYPES[type].name}${type !== 'custom' && f ? `: ${f.slice(0, 50)}` : type === 'custom' ? `: ${f.slice(0, 50)}` : ''}`;
      const guide = await db.put('guides', { id: db.uid(), notebookId: nb.id, title, type, body, at: Date.now() });
      await refresh();
      showGuide(view, guide, refresh);
    } catch (err) { showError(err); }
  }));

  $$('.saved-item[data-id]', view).forEach(row => {
    const g = guides.find(x => x.id === row.dataset.id);
    row.addEventListener('click', e => { if (!e.target.closest('.del')) showGuide(view, g, refresh); });
    $('.del', row).addEventListener('click', async () => {
      if (!confirmAction(`Delete "${g.title}"?`)) return;
      await db.del('guides', g.id);
      refresh();
    });
  });
}

async function showGuide(view, g, refresh) {
  const out = $('#guideOut', view);
  if (!out) return;
  out.innerHTML = `
    <div class="card">
      <div class="row no-print" style="margin-bottom:8px">
        <h2 style="margin:0">${esc(g.title)}</h2><span class="spacer"></span>
        <button class="btn btn-ghost btn-sm" id="gCopy" type="button">Copy</button>
        <button class="btn btn-ghost btn-sm" id="gDl" type="button">Download .md</button>
        <button class="btn btn-ghost btn-sm" id="gPrint" type="button">Print / PDF</button>
        <button class="icon-btn" id="gClose" type="button" aria-label="Close">✕</button>
      </div>
      <div class="prose">${await md(g.body)}</div>
    </div>`;
  out.scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#gCopy', out).addEventListener('click', async () => { await navigator.clipboard.writeText(g.body); toast('Copied as Markdown.'); });
  $('#gDl', out).addEventListener('click', () => download(`${slug(g.title)}.md`, g.body, 'text/markdown'));
  $('#gPrint', out).addEventListener('click', () => window.print());
  $('#gClose', out).addEventListener('click', () => { out.innerHTML = ''; });
}
