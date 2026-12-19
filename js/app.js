import * as db from './db.js';
import { getSettings, saveSettings } from './claude.js';
import { $, $$, esc, toast, showError, download, confirmAction } from './ui.js';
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

// ---------- routing (#/notebookId/tab) ----------
function readHash() {
  const [, id, tab] = location.hash.split('/');
  return { id, tab: TABS.some(t => t.id === tab) ? tab : null };
}
function go(id, tab = state.tab) {
  const next = `#/${id}/${tab}`;
  if (location.hash !== next) location.hash = next;
  else route();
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
  const hasKey = !!getSettings().apiKey;
  main.innerHTML = `
    <div class="welcome card">
      <h1>Welcome to StudyNook</h1>
      <p class="muted">Your own source-grounded study space. Upload class material, then chat with it, drill flashcards, take practice quizzes, make study guides and listen to audio overviews.</p>
      <ol class="steps">
        <li><div><strong>Add your Claude API key</strong> ${hasKey ? '<span class="pill accent">done</span>' : ''}<div class="small muted">It stays in this browser only.</div>
          ${hasKey ? '' : '<button class="btn btn-sm" id="wSettings" type="button" style="margin-top:6px">Open settings</button>'}</div></li>
        <li><div><strong>Make a notebook for each class</strong><div class="small muted">e.g. Anatomy &amp; Physiology I, Developmental Psych</div></div></li>
        <li><div><strong>Upload sources</strong><div class="small muted">Slides as PDF, your notes, chapters, a syllabus</div></div></li>
      </ol>
      <button class="btn btn-primary" id="wNew" type="button">+ Create your first notebook</button>
    </div>`;
  $('#wSettings')?.addEventListener('click', openSettings);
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
      ${getSettings().apiKey ? '' : `<p class="notice info no-print">Add your Claude API key in <a href="#" id="keyLink">Settings</a> to use the AI features.</p>`}
      <div class="tabs" role="tablist">
        ${TABS.map(t => `<button class="tab" role="tab" data-tab="${t.id}" aria-selected="${state.tab === t.id}" type="button">${t.label}${counts[t.id] ? `<span class="count" title="${t.id === 'cards' ? 'due now' : ''}">${counts[t.id]}</span>` : ''}</button>`).join('')}
      </div>
      <section id="view" role="tabpanel"></section>
    </div>`;

  $('#keyLink')?.addEventListener('click', e => { e.preventDefault(); openSettings(); });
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
    if (!confirmAction(`Delete "${nb.name}" and everything in it (sources, cards, guides, quizzes)? This can't be undone.`)) return;
    await db.deleteNotebook(nb.id);
    await loadNotebooks();
    const next = state.notebooks[0];
    if (next) go(next.id, 'sources');
    else { state.current = null; location.hash = ''; route(); }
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
  const { id, tab } = readHash();
  if (tab) state.tab = tab;
  state.current = state.notebooks.find(n => n.id === id) || null;
  if (!state.current && state.notebooks.length) {
    // Reopen the last notebook, or the first one.
    const last = localStorage.getItem('studynook.last');
    const nb = state.notebooks.find(n => n.id === last) || state.notebooks[0];
    return go(nb.id, state.tab);
  }
  await renderSidebar();
  if (!state.current) return renderWelcome();
  localStorage.setItem('studynook.last', state.current.id);
  document.title = `${state.current.name} · StudyNook`;
  await renderNotebook();
}

async function newNotebook() {
  const name = window.prompt('Name this notebook (e.g. a class):', 'Anatomy & Physiology I');
  if (name === null) return;
  const nb = await db.put('notebooks', {
    id: db.uid(), name: name.trim() || 'Untitled notebook',
    color: NB_COLORS[state.notebooks.length % NB_COLORS.length].hex, createdAt: Date.now(),
  });
  go(nb.id, 'sources');
}

// ---------- settings ----------
const dlg = $('#settingsDialog');
const fields = ['apiKey', 'model', 'aboutMe', 'prefPlain', 'prefMnemonics', 'prefClinical', 'prefExam', 'prefOther'];

function openSettings() {
  const s = getSettings();
  for (const f of fields) {
    const el = $(`#${f}`);
    if (el.type === 'checkbox') el.checked = !!s[f];
    else el.value = s[f] ?? '';
  }
  $('#apiKey').type = 'password';
  $('#toggleKey').textContent = 'Show';
  dlg.showModal();
}

$('#settingsForm').addEventListener('submit', e => {
  if (e.submitter?.value !== 'save') return;
  const patch = {};
  for (const f of fields) {
    const el = $(`#${f}`);
    patch[f] = el.type === 'checkbox' ? el.checked : el.value.trim();
  }
  if (patch.apiKey && !patch.apiKey.startsWith('sk-')) toast('That doesn\'t look like a Claude API key (they start with "sk-ant-"). Saved anyway.', { error: true });
  else toast('Settings saved.');
  saveSettings(patch);
  route();
});
$('#toggleKey').addEventListener('click', () => {
  const k = $('#apiKey');
  k.type = k.type === 'password' ? 'text' : 'password';
  $('#toggleKey').textContent = k.type === 'password' ? 'Show' : 'Hide';
});
$('#clearKey').addEventListener('click', () => {
  saveSettings({ apiKey: '' });
  $('#apiKey').value = '';
  toast('API key removed from this browser.');
});
$('#exportData').addEventListener('click', async () => {
  const data = await db.exportAll();
  download(`studynook-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data), 'application/json');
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
window.addEventListener('hashchange', route);

// Ask the browser not to evict our data when storage is tight.
navigator.storage?.persist?.();

route();
