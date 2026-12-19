import * as db from '../db.js';
import { estimateTokens } from '../claude.js';
import { $, $$, esc, toast, showError, fmtNum, confirmAction } from '../ui.js';

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
const MAMMOTH = 'https://cdn.jsdelivr.net/npm/mammoth@1.13.1/mammoth.browser.min.js';

// Above this, a single request gets slow and expensive; we warn.
const WARN_TOKENS = 150_000;

// ---------- file parsing ----------
async function pdfToText(file) {
  const pdfjs = await import(PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    let line = '';
    let lastY;
    const lines = [];
    for (const item of content.items) {
      const y = item.transform?.[5];
      if (lastY !== undefined && Math.abs(y - lastY) > 2) { lines.push(line); line = ''; }
      line += item.str;
      if (item.hasEOL) { lines.push(line); line = ''; }
      lastY = y;
    }
    if (line) lines.push(line);
    const text = lines.map(l => l.trim()).filter(Boolean).join('\n');
    pages.push(`[Page ${p}]\n${text}`);
  }
  const joined = pages.join('\n\n');
  if (joined.replace(/\[Page \d+\]/g, '').trim().length < 20) {
    throw new Error(`"${file.name}" looks like a scanned PDF with no selectable text. Try exporting it with OCR, or paste the text instead.`);
  }
  return joined;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if ([...document.scripts].some(s => s.src === src)) return resolve();
    const s = Object.assign(document.createElement('script'), { src, onload: resolve, onerror: () => reject(new Error('Could not load the Word reader.')) });
    document.head.append(s);
  });
}

async function docxToText(file) {
  await loadScript(MAMMOTH);
  const { value } = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  return value;
}

async function fileToText(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) return pdfToText(file);
  if (name.endsWith('.docx')) return docxToText(file);
  if (/\.(txt|md|markdown|csv|html?)$/.test(name) || file.type.startsWith('text/')) return file.text();
  throw new Error(`"${file.name}" isn't a supported type. Use PDF, Word (.docx), .txt or .md.`);
}

function kindOf(name) {
  const ext = name.split('.').pop().toLowerCase();
  return { pdf: 'PDF', docx: 'Word', md: 'Markdown', txt: 'Text' }[ext] || 'Text';
}

export async function addSource(notebookId, { name, text, kind }) {
  const clean = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) throw new Error(`"${name}" had no readable text.`);
  return db.put('sources', {
    id: db.uid(), notebookId, name, kind, text: clean,
    chars: clean.length, enabled: true, addedAt: Date.now(),
  });
}

export async function enabledSources(notebookId) {
  const all = await db.byNotebook('sources', notebookId);
  return all.filter(s => s.enabled).sort((a, b) => a.addedAt - b.addedAt);
}

// ---------- view ----------
export async function renderSources(view, nb, { refresh }) {
  const sources = (await db.byNotebook('sources', nb.id)).sort((a, b) => a.addedAt - b.addedAt);
  const on = sources.filter(s => s.enabled);
  const tokens = estimateTokens(on.reduce((n, s) => n + s.chars, 0));

  view.innerHTML = `
    <div class="stack">
      <label class="drop" id="drop" tabindex="0">
        <input type="file" id="fileInput" multiple accept=".pdf,.docx,.txt,.md,.markdown,text/plain" hidden />
        <strong>Drop files here or click to upload</strong>
        <div class="small muted">PDF, Word (.docx), .txt or .md: lecture slides exported to PDF, syllabi, your notes, textbook chapters</div>
      </label>

      <details class="card" id="pasteBox">
        <summary><strong>Paste text instead</strong> <span class="muted small">(notes, a web page, a transcript)</span></summary>
        <div class="stack" style="margin-top:12px">
          <input type="text" id="pasteName" placeholder="Title, e.g. Lecture 4 notes: Cardiac cycle" />
          <textarea id="pasteText" rows="7" placeholder="Paste your text here"></textarea>
          <div class="row"><span class="spacer"></span><button class="btn btn-primary" id="pasteAdd" type="button">Add source</button></div>
        </div>
      </details>

      <div class="totals">
        <h2 style="margin:0">Sources <span class="muted small">${on.length} of ${sources.length} in use</span></h2>
        <span class="pill ${tokens > WARN_TOKENS ? 'warn' : 'accent'}" title="Approximate size sent to Claude with each request">≈ ${fmtNum(tokens)} tokens</span>
      </div>
      ${tokens > WARN_TOKENS ? `<p class="notice">That's a lot of material for every request, which makes each one slower and pricier. Untick sources you don't need right now, like other chapters.</p>` : ''}

      <div class="src-list" id="srcList">
        ${sources.length ? sources.map(s => `
          <div class="src ${s.enabled ? '' : 'off'}" data-id="${s.id}">
            <input type="checkbox" class="toggle" ${s.enabled ? 'checked' : ''} aria-label="Use ${esc(s.name)} in AI answers" title="Use in chat and generators" />
            <div style="min-width:0">
              <div class="src-name" title="${esc(s.name)}">${esc(s.name)}</div>
              <div class="small muted">${esc(s.kind)} · ${fmtNum(Math.round(s.chars / 5.5))} words · ≈ ${fmtNum(estimateTokens(s.chars))} tokens</div>
            </div>
            <div class="row">
              <button class="btn btn-ghost btn-sm preview" type="button">Preview</button>
              <button class="icon-btn remove" type="button" aria-label="Delete ${esc(s.name)}" title="Delete">✕</button>
            </div>
          </div>`).join('') : `<div class="empty card"><h2>No sources yet</h2><p>Upload your lecture slides, notes or a chapter to get started. The AI answers only from what you add here.</p></div>`}
      </div>
    </div>`;

  const fileInput = $('#fileInput', view);
  const drop = $('#drop', view);

  async function handleFiles(files) {
    if (!files.length) return;
    let added = 0;
    drop.innerHTML = `<span class="spinner"></span> Reading ${files.length} file${files.length > 1 ? 's' : ''}…`;
    for (const file of files) {
      try {
        const text = await fileToText(file);
        await addSource(nb.id, { name: file.name.replace(/\.[^.]+$/, ''), text, kind: kindOf(file.name) });
        added++;
      } catch (e) { showError(e); }
    }
    if (added) toast(`Added ${added} source${added > 1 ? 's' : ''}.`);
    refresh();
  }

  fileInput.addEventListener('change', () => handleFiles([...fileInput.files]));
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => handleFiles([...e.dataTransfer.files]));

  $('#pasteAdd', view).addEventListener('click', async () => {
    const text = $('#pasteText', view).value;
    const name = $('#pasteName', view).value.trim() || `Pasted notes ${new Date().toLocaleDateString()}`;
    if (!text.trim()) return toast('Paste some text first.');
    try {
      await addSource(nb.id, { name, text, kind: 'Pasted' });
      toast('Source added.');
      refresh();
    } catch (e) { showError(e); }
  });

  for (const row of $$('.src[data-id]', view)) {
    const id = row.dataset.id;
    const src = sources.find(s => s.id === id);
    $('.toggle', row).addEventListener('change', async e => {
      await db.put('sources', { ...src, enabled: e.target.checked });
      refresh();
    });
    $('.remove', row).addEventListener('click', async () => {
      if (!confirmAction(`Delete "${src.name}"? Flashcards and guides you already made stay.`)) return;
      await db.del('sources', id);
      refresh();
    });
    $('.preview', row).addEventListener('click', () => {
      const open = $('.src-preview', row);
      if (open) return open.remove();
      row.insertAdjacentHTML('beforeend', `<div class="src-preview"><pre>${esc(src.text.slice(0, 6000))}${src.text.length > 6000 ? '\n\n…' : ''}</pre></div>`);
    });
  }
}
