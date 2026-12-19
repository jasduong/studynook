import * as db from './db.js';
import { getSettings, saveSettings, loadSettings, getSample } from './claude.js';
import { $, $$, esc, toast, showError, download, confirmAction, promptText } from './ui.js';
import { isDue } from './srs.js';
import { renderSources } from './views/sources.js';
import { renderChat } from './views/chat.js';
import { renderCards } from './views/cards.js';
import { renderQuiz } from './views/quiz.js';
import { renderGuides } from './views/guides.js';
import { renderAudio } from './views/audio.js';

const TABS = [
  { id: 'sources', label: 'Sources', render: renderSources },
  { id: 'chat', label: 'Chat', render: renderChat },
  { id: 'cards', label: 'Flashcards', render: renderCards },
  { id: 'quiz', label: 'Quiz', render: renderQuiz },
  { id: 'guides', label: 'Study guides', render: renderGuides },
  { id: 'audio', label: 'Audio', render: renderAudio },
];

// Notebook dot colors, drawn from the Candlelight palette.
const NB_COLORS = [
  { name: 'Dusty mauve', hex: '#a8697a' },
  { name: 'Sage', hex: '#b7bb88' },
  { name: 'Olive', hex: '#6e6b41' },
  { name: 'Wine', hex: '#8a3045' },
  { name: 'Candle gold', hex: '#c9a66b' },
  { name: 'Cocoa rose', hex: '#9c7766' },
];
const colorOf = (nb) => nb.color || NB_COLORS[Math.max(0, state.notebooks.indexOf(nb)) % NB_COLORS.length].hex;

const state = { notebooks: [], current: null, tab: 'sources' };
const main = $('#main');

// ---------- navigation (kept in memory; remembered in this browser) ----------
const LAST = 'studynook.last';
function remember() {
  try { localStorage.setItem(LAST, JSON.stringify({ id: state.current?.id, tab: state.tab })); } catch { /* ignore */ }
}
function recall() {
  try { return JSON.parse(localStorage.getItem(LAST) || '{}'); } catch { return {}; }
}
function go(id, tab = state.tab) {
  state.wantId = id;
  state.tab = tab;
  route();
}

async function loadNotebooks() {
  state.notebooks = (await db.all('notebooks')).sort((a, b) => a.createdAt - b.createdAt);
}

async function renderSidebar() {
  const allCards = await db.all('cards');
  const dueBy = {};
  for (const c of allCards) if (isDue(c)) dueBy[c.notebookId] = (dueBy[c.notebookId] || 0) + 1;
  $('#notebookList').innerHTML = state.notebooks.map(nb => `
    <button class="nb-item" data-id="${nb.id}" aria-current="${state.current?.id === nb.id}" type="button">
      <span class="nb-name"><span class="dot" style="--c:${colorOf(nb)}"></span>${esc(nb.name)}</span>
      ${dueBy[nb.id] ? `<span class="pill accent badge" title="Flashcards due">${dueBy[nb.id]}</span>` : ''}
    </button>`).join('');
  $$('#notebookList .nb-item').forEach(b => b.addEventListener('click', () => go(b.dataset.id)));
}

function renderWelcome() {
  main.innerHTML = `
    <div class="welcome card">
      <h1>Welcome to StudyNook</h1>
      <p class="muted">Your own source-grounded study space. Upload class material, then chat with it, drill flashcards, take practice quizzes, make study guides and listen to audio overviews.</p>
      <ol class="steps">
        <li><div><strong>Allow StudyNook to use Claude</strong><div class="small muted">The first time you use an AI feature, Claude asks for your OK. It runs on your Claude plan, with no API key or extra bill.</div></div></li>
        <li><div><strong>Make a notebook for each class</strong><div class="small muted">e.g. Anatomy &amp; Physiology I, Developmental Psych</div></div></li>
        <li><div><strong>Upload sources</strong><div class="small muted">Slides as PDF, your notes, chapters, a syllabus</div></div></li>
      </ol>
      <button class="btn btn-primary" id="wNew" type="button">+ Create your first notebook</button>
    </div>`;
  $('#wNew').addEventListener('click', newNotebook);
}

async function renderNotebook() {
  const nb = state.current;
  const [sources, cards] = await Promise.all([db.byNotebook('sources', nb.id), db.byNotebook('cards', nb.id)]);
  const due = cards.filter(c => isDue(c)).length;
  const counts = { sources: sources.length, cards: due };

  main.innerHTML = `
    <div class="wrap">
      <div class="nb-head">
        <div class="title-row" style="flex:1;min-width:0">
          <button class="color-btn" id="nbColor" type="button" title="Change notebook color" aria-label="Change notebook color" aria-haspopup="true"><span class="dot dot-lg" style="--c:${colorOf(nb)}"></span></button>
          <div style="flex:1;min-width:0">
          <input class="nb-title" id="nbTitle" value="${esc(nb.name)}" aria-label="Notebook name" maxlength="80" />
          <div class="nb-meta" style="padding-left:0">${sources.length} source${sources.length === 1 ? '' : 's'} · ${cards.length} flashcard${cards.length === 1 ? '' : 's'}</div>
          </div>
        </div>
        <div class="row">
          <button class="icon-btn" id="nbDelete" type="button" title="Delete notebook" aria-label="Delete notebook">🗑</button>
        </div>
      </div>
      ${state.noClaude ? `<p class="notice info no-print">AI features work when StudyNook is opened inside Claude (claude.ai or the Claude app).</p>` : ''}
      <div class="tabs" role="tablist">
        ${TABS.map(t => `<button class="tab" role="tab" data-tab="${t.id}" aria-selected="${state.tab === t.id}" type="button">${t.label}${counts[t.id] ? `<span class="count" title="${t.id === 'cards' ? 'due now' : ''}">${counts[t.id]}</span>` : ''}</button>`).join('')}
      </div>
      <section id="view" role="tabpanel"></section>
    </div>`;

  $$('.tab').forEach(b => b.addEventListener('click', () => go(nb.id, b.dataset.tab)));

  const title = $('#nbTitle');
  const saveTitle = async () => {
    const name = title.value.trim() || 'Untitled notebook';
    if (name === nb.name) return;
    nb.name = name;
    await db.put('notebooks', nb);
    renderSidebar();
  };
  title.addEventListener('blur', saveTitle);
  title.addEventListener('keydown', e => { if (e.key === 'Enter') title.blur(); });

  $('#nbColor').addEventListener('click', e => {
    e.stopPropagation();
    const open = $('.color-menu');
    if (open) return open.remove();
    const current = colorOf(nb);
    $('#nbColor').insertAdjacentHTML('afterend', `<div class="color-menu" role="menu">${NB_COLORS.map(c =>
      `<button type="button" role="menuitemradio" style="--c:${c.hex}" data-hex="${c.hex}" title="${c.name}" aria-label="${c.name}" aria-pressed="${c.hex === current}"></button>`).join('')}</div>`);
    const menu = $('.color-menu');
    $$('button', menu).forEach(b => b.addEventListener('click', async () => {
      nb.color = b.dataset.hex;
      await db.put('notebooks', nb);
      menu.remove();
      $('#nbColor .dot').style.setProperty('--c', nb.color);
      renderSidebar();
    }));
    setTimeout(() => document.addEventListener('click', function close(ev) {
      if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('click', close); }
    }), 0);
  });

  $('#nbDelete').addEventListener('click', async () => {
    if (!await confirmAction(`Delete "${nb.name}" and everything in it (sources, cards, guides, quizzes)? This can't be undone.`)) return;
    await db.deleteNotebook(nb.id);
    await loadNotebooks();
    const next = state.notebooks[0];
    if (next) go(next.id, 'sources');
    else { state.current = null; state.wantId = null; route(); }
  });

  await renderTab();
}

async function renderTab() {
  const view = $('#view');
  const tab = TABS.find(t => t.id === state.tab);
  const refresh = async () => {
    // Re-render just the tab body, then counts in the header/sidebar.
    await tab.render(view, state.current, { refresh });
    updateCounts();
  };
  try {
    await tab.render(view, state.current, { refresh });
  } catch (e) {
    showError(e);
  }
}

async function updateCounts() {
  if (!state.current) return;
  const [sources, cards] = await Promise.all([db.byNotebook('sources', state.current.id), db.byNotebook('cards', state.current.id)]);
  const due = cards.filter(c => isDue(c)).length;
  const meta = $('.nb-meta');
  if (meta) meta.textContent = `${sources.length} source${sources.length === 1 ? '' : 's'} · ${cards.length} flashcard${cards.length === 1 ? '' : 's'}`;
  const set = (id, n) => {
    const tab = $(`.tab[data-tab="${id}"]`);
    if (!tab) return;
    $('.count', tab)?.remove();
    if (n) tab.insertAdjacentHTML('beforeend', `<span class="count">${n}</span>`);
  };
  set('sources', sources.length);
  set('cards', due);
  renderSidebar();
}

async function route() {
  document.dispatchEvent(new Event('studynook:navigate'));
  await loadNotebooks();
  state.current = state.notebooks.find(n => n.id === state.wantId) || state.notebooks[0] || null;
  await renderSidebar();
  if (!state.current) return renderWelcome();
  state.wantId = state.current.id;
  remember();
  document.title = `${state.current.name} · StudyNook`;
  await renderNotebook();
}

async function newNotebook() {
  const name = await promptText('Name this notebook (e.g. a class)', 'Anatomy & Physiology I');
  if (name === null) return;
  const nb = await db.put('notebooks', {
    id: db.uid(), name: name.trim() || 'Untitled notebook',
    color: NB_COLORS[state.notebooks.length % NB_COLORS.length].hex, createdAt: Date.now(),
  });
  go(nb.id, 'sources');
}

// ---------- settings ----------
const dlg = $('#settingsDialog');
const fields = ['aboutMe', 'prefPlain', 'prefMnemonics', 'prefClinical', 'prefExam', 'prefOther'];

function openSettings() {
  const st = getSettings();
  for (const f of fields) {
    const el = $(`#${f}`);
    if (el.type === 'checkbox') el.checked = !!st[f];
    else el.value = st[f] ?? '';
  }
  $('#storageNote').textContent = db.storageKind() === 'cloud'
    ? 'Your notebooks are saved privately to your Claude account, so they sync across your devices. Only you can see them.'
    : 'Your notebooks are saved in this browser only. Open StudyNook inside Claude to sync them across devices.';
  dlg.showModal();
}

$('#settingsForm').addEventListener('submit', async e => {
  e.preventDefault();
  const patch = {};
  for (const f of fields) {
    const el = $(`#${f}`);
    patch[f] = el.type === 'checkbox' ? el.checked : el.value.trim();
  }
  dlg.close();
  await saveSettings(patch);
  toast('Settings saved.');
});
$('#exportData').addEventListener('click', async () => {
  const data = await db.exportAll();
  const d = new Date();
  download(`studynook-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`, JSON.stringify(data));
});
$('#importData').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    await db.importAll(JSON.parse(await file.text()));
    toast('Backup imported.');
    dlg.close();
    route();
  } catch (err) { showError(err); }
  e.target.value = '';
});

$$('[data-close]', dlg).forEach(b => b.addEventListener('click', () => dlg.close()));
$('#openSettings').addEventListener('click', openSettings);
$('#newNotebook').addEventListener('click', newNotebook);
document.addEventListener('open-settings', openSettings);

// ---------- start ----------
(async () => {
  main.innerHTML = '<div class="welcome empty"><span class="spinner"></span><p style="margin-top:10px">Opening your notebooks…</p></div>';
  await db.init();
  await loadSettings();
  const last = recall();
  state.wantId = last.id;
  if (TABS.some(t => t.id === last.tab)) state.tab = last.tab;
  await route();
  getSample().then(s => {
    if (!s) { state.noClaude = true; if (state.current) renderNotebook(); }
  });
})();
