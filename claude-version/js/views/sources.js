import * as db from '../db.js';
import { estimateTokens, callClaude, imageLimits, getSettings, saveSettings, SOURCE_CHAR_BUDGET } from '../claude.js';
import { $, $$, esc, toast, showError, fmtNum, confirmAction } from '../ui.js';

const PDFJS = new URL('../../vendor/pdf.min.mjs', import.meta.url).href;
const PDFJS_WORKER = new URL('../../vendor/pdf.worker.min.mjs', import.meta.url).href;
const MAMMOTH = 'https://cdn.jsdelivr.net/npm/mammoth@1.13.1/mammoth.browser.min.js';
const WARN_TOKENS = 40_000;
const BIG_PDF_PAGES = 40;

let pdfjsP;
const loadPdf = () => pdfjsP ??= import(PDFJS).then(m => { m.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; return m; });

// ---------- text extraction ----------
async function pageText(page) {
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
  return lines.map(l => l.trim()).filter(Boolean).join('\n');
}

async function pageImage(page) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2.5, 1600 / Math.max(base.width, base.height));
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
}

/** Ask Claude to transcribe page images (handwriting, typed text, diagrams). */
async function transcribe(name, pages, onProgress) {
  const lim = await imageLimits();
  if (!lim) throw new Error('Handwriting reading needs StudyNook to be open inside Claude.');
  const per = Math.max(1, Math.min(lim.maxCount || 4, 4));
  const out = [];
  for (let i = 0; i < pages.length; i += per) {
    const batch = pages.slice(i, i + per);
    onProgress?.(i, pages.length);
    const hint = batch.map(p => p.text ? `Page ${p.n} machine-readable text (may be partial):\n${p.text.slice(0, 3000)}` : '').filter(Boolean).join('\n\n');
    const r = await callClaude({
      system: 'You transcribe a student\'s study notes from page images, accurately and completely.',
      messages: [{
        role: 'user',
        content: `The ${batch.length} attached image(s) are page${batch.length > 1 ? 's' : ''} ${batch.map(p => p.n).join(', ')} of my notes "${name}", in order.
Transcribe EVERYTHING on each page: handwriting, typed or printed text, labels, arrows and annotations.
- Start each page with a line "[Page N]".
- Keep the structure with Markdown headings, bullets and indentation.
- Describe each diagram or drawing briefly as [Diagram: …], including its labels.
- Keep my abbreviations; write [?] for a word you can't read. Do not add explanations or anything that isn't on the page.
${hint ? `\nTo help with spelling, here is text extracted from these pages:\n${hint}` : ''}`,
      }],
      images: batch.map(p => p.image),
    });
    out.push(r.text.trim());
  }
  onProgress?.(pages.length, pages.length);
  return out.join('\n\n');
}

async function pdfToText(file, { handwriting, onProgress }) {
  const pdfjs = await loadPdf();
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    pages.push({ n, page, text: await pageText(page) });
  }
  const typed = pages.map(p => `[Page ${p.n}]\n${p.text}`).join('\n\n');
  const textChars = pages.reduce((c, p) => c + p.text.replace(/\s/g, '').length, 0);

  if (!handwriting) {
    if (textChars < 20 * pages.length) {
      throw new Error(`"${file.name}" has little or no typed text (it may be handwritten). Turn on "Read handwriting" above, then upload it again.`);
    }
    return { text: typed, kind: 'PDF' };
  }
  if (pages.length > BIG_PDF_PAGES &&
    !await confirmAction(`"${file.name}" has ${pages.length} pages. Reading handwriting on every page uses a fair amount of your Claude usage. Continue?`, 'Read it')) {
    return { text: typed, kind: 'PDF' };
  }
  for (const p of pages) p.image = await pageImage(p.page);
  const text = await transcribe(file.name, pages, onProgress);
  return { text, kind: 'Handwritten PDF' };
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if ([...document.scripts].some(s => s.src === src)) return resolve();
    const s = Object.assign(document.createElement('script'), { src, onload: resolve, onerror: () => reject(new Error('Could not load the Word reader.')) });
    document.head.append(s);
  });
}

async function fileToText(file, opts) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf')) return pdfToText(file, opts);
  if (/\.(png|jpe?g|webp|gif)$/.test(name) || /^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    return { text: await transcribe(file.name, [{ n: 1, image: file, text: '' }], opts.onProgress), kind: 'Photo' };
  }
  if (/\.(heic|heif)$/.test(name)) throw new Error(`"${file.name}" is a HEIC photo. Export it as JPEG (or share it as "Most Compatible") and upload again.`);
  if (name.endsWith('.docx')) {
    await loadScript(MAMMOTH);
    const { value } = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return { text: value, kind: 'Word' };
  }
  if (/\.(txt|md|markdown|csv|html?)$/.test(name) || file.type.startsWith('text/')) {
    return { text: await file.text(), kind: name.endsWith('.md') ? 'Markdown' : 'Text' };
  }
  throw new Error(`"${file.name}" isn't a supported type. Use PDF, a photo (JPEG/PNG), Word (.docx), .txt or .md.`);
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
  const chars = on.reduce((n, s) => n + s.chars, 0);
  const tokens = estimateTokens(chars);
  const over = chars > SOURCE_CHAR_BUDGET;
  const canSee = !!(await imageLimits());
  const hw = canSee && getSettings().readHandwriting;

  view.innerHTML = `
    <div class="stack">
      <label class="drop" id="drop" tabindex="0">
        <input type="file" id="fileInput" multiple accept=".pdf,.docx,.txt,.md,.markdown,text/plain${canSee ? ',image/png,image/jpeg,image/webp' : ''}" hidden />
        <strong>Drop files here or click to upload</strong>
        <div class="small muted">Notability or GoodNotes PDFs${canSee ? ', photos of notes' : ''}, lecture slides, Word files, .txt or .md</div>
      </label>
      ${canSee ? `
      <label class="check hw-toggle"><input type="checkbox" id="hwToggle" ${hw ? 'checked' : ''} />
        <span><strong>Read handwriting in PDFs</strong> <span class="muted small">Claude reads every page, including Apple Pencil notes and diagrams. Turn off for typed-only PDFs to save usage.</span></span></label>` : ''}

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
        <span class="pill ${over || tokens > WARN_TOKENS ? 'warn' : 'accent'}" title="Approximate size sent to Claude with each request">≈ ${fmtNum(tokens)} tokens</span>
      </div>
      ${over ? `<p class="notice">That's more than Claude can read in one request. Untick some sources, like other chapters, before using chat or the generators.</p>`
        : tokens > WARN_TOKENS ? `<p class="notice">That's a lot of material for every request, which makes answers slower and uses more of your Claude usage. Untick sources you don't need right now.</p>` : ''}

      <div class="src-list" id="srcList">
        ${sources.length ? sources.map(s => `
          <div class="src ${s.enabled ? '' : 'off'}" data-id="${esc(s.id)}">
            <input type="checkbox" class="toggle" ${s.enabled ? 'checked' : ''} aria-label="Use ${esc(s.name)} in AI answers" title="Use in chat and generators" />
            <div style="min-width:0">
              <div class="src-name" title="${esc(s.name)}">${esc(s.name)}</div>
              <div class="small muted">${esc(s.kind)} · ${fmtNum(Math.round(s.chars / 5.5))} words · ≈ ${fmtNum(estimateTokens(s.chars))} tokens</div>
            </div>
            <div class="row">
              <button class="btn btn-ghost btn-sm preview" type="button">${/Handwritten|Photo/.test(s.kind) ? 'Check text' : 'View'}</button>
              <button class="icon-btn remove" type="button" aria-label="Delete ${esc(s.name)}" title="Delete">✕</button>
            </div>
          </div>`).join('') : `<div class="empty card"><h2>No sources yet</h2><p>Upload your Notability notes, lecture slides or a chapter to get started. The AI answers only from what you add here.</p></div>`}
      </div>
    </div>`;

  const fileInput = $('#fileInput', view);
  const drop = $('#drop', view);
  let working = false;

  async function handleFiles(files) {
    if (!files.length || working) return;
    working = true;
    let added = 0;
    for (const [i, file] of files.entries()) {
      const label = `${files.length > 1 ? `File ${i + 1} of ${files.length}: ` : ''}${file.name}`;
      drop.innerHTML = `<span class="spinner"></span> Reading ${esc(label)}…`;
      try {
        const { text, kind } = await fileToText(file, {
          handwriting: hw,
          onProgress: (done, total) => {
            drop.innerHTML = `<span class="spinner"></span> Reading handwriting in ${esc(label)}… page ${Math.min(done + 1, total)} of ${total}<div class="progress" style="margin:10px auto 0;max-width:320px"><div style="width:${Math.round((done / total) * 100)}%"></div></div>`;
          },
        });
        await addSource(nb.id, { name: file.name.replace(/\.[^.]+$/, ''), text, kind });
        added++;
      } catch (e) { showError(e); }
    }
    working = false;
    if (added) toast(`Added ${added} source${added > 1 ? 's' : ''}.`);
    refresh();
  }

  fileInput.addEventListener('change', () => handleFiles([...fileInput.files]));
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => handleFiles([...e.dataTransfer.files]));
  $('#hwToggle', view)?.addEventListener('change', async e => { await saveSettings({ readHandwriting: e.target.checked }); refresh(); });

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
      if (!await confirmAction(`Delete "${src.name}"? Flashcards and guides you already made stay.`)) return;
      await db.del('sources', id);
      refresh();
    });
    $('.preview', row).addEventListener('click', () => {
      const open = $('.src-preview', row);
      if (open) return open.remove();
      row.insertAdjacentHTML('beforeend', `
        <div class="src-preview">
          <p class="small muted" style="margin:6px 0">You can fix any misread words here. The AI uses this text.</p>
          <textarea rows="14" class="src-edit"></textarea>
          <div class="row" style="margin-top:8px"><span class="spacer"></span><button class="btn btn-primary btn-sm save-edit" type="button">Save changes</button></div>
        </div>`);
      const ta = $('.src-edit', row);
      ta.value = src.text;
      $('.save-edit', row).addEventListener('click', async () => {
        const text = ta.value.trim();
        if (!text) return toast('The text can\'t be empty.');
        await db.put('sources', { ...src, text, chars: text.length });
        toast('Saved.');
        refresh();
      });
    });
  }
}
