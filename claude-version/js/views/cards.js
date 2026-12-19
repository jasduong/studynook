import * as db from '../db.js';
import { callClaude, tutorSystem, sourcesAsText, textOf, extractJSON } from '../claude.js';
import { $, $$, esc, toast, showError, busy, shuffle, confirmAction, download, slug } from '../ui.js';
import { newCardFields, schedule, previewLabel, isDue, isNew, isLearned } from '../srs.js';
import { enabledSources } from './sources.js';

const GRADES = [
  { g: 0, label: 'Again', key: '1' },
  { g: 1, label: 'Hard', key: '2' },
  { g: 2, label: 'Good', key: '3' },
  { g: 3, label: 'Easy', key: '4' },
];

export async function makeCards(notebookId, raw, origin = 'ai') {
  const cards = raw
    .filter(c => c && c.front && c.back)
    .map(c => ({
      id: db.uid(), notebookId,
      front: String(c.front).trim(), back: String(c.back).trim(),
      topic: (c.topic || '').toString().trim(), origin,
      createdAt: Date.now(), ...newCardFields(),
    }));
  await db.putMany('cards', cards);
  return cards;
}

async function generate(nb, { count, focus, style }) {
  const sources = await enabledSources(nb.id);
  if (!sources.length) throw new Error('Add or turn on at least one source first.');
  const existing = (await db.byNotebook('cards', nb.id)).map(c => c.front).slice(-150);

  const styleText = {
    mixed: 'Mix definitions, "why/how" questions, cause-and-effect, and compare/contrast.',
    terms: 'Focus on vocabulary: term on the front, a clear definition on the back.',
    concepts: 'Focus on understanding: "why", "how" and "what happens if" questions, not just definitions.',
    clinical: 'Write short clinical-scenario cards that apply the concepts (still answerable from the sources).',
  }[style];

  const prompt = `Create ${count} high-quality flashcards from the sources below.
${focus ? `Focus on: ${focus}\n` : ''}${styleText}
Rules:
- Each card tests ONE idea. Front: a question or prompt (max ~25 words). Back: a concise answer (max ~45 words), adding a mnemonic only when genuinely helpful.
- Only use facts supported by the sources.
- "topic" is a 1–3 word label (e.g. "Cardiac cycle").
${existing.length ? `- Do not duplicate these existing cards:\n${existing.map(f => `  • ${f}`).join('\n')}\n` : ''}
Return ONLY a JSON array: [{"front": "...", "back": "...", "topic": "..."}]

${sourcesAsText(sources)}`;

  const data = await callClaude({
    system: tutorSystem('You write flashcards. Output valid JSON only.'),
    messages: [{ role: 'user', content: prompt }],
    maxTokens: Math.min(16000, 400 + count * 160),
  });
  const parsed = extractJSON(textOf(data));
  if (!Array.isArray(parsed) || !parsed.length) throw new Error('No flashcards came back. Try again.');
  return makeCards(nb.id, parsed);
}

export async function renderCards(view, nb, { refresh }) {
  const cards = (await db.byNotebook('cards', nb.id)).sort((a, b) => a.createdAt - b.createdAt);
  const due = cards.filter(c => isDue(c));
  const learned = cards.filter(isLearned).length;
  const topics = [...new Set(cards.map(c => c.topic).filter(Boolean))].sort();

  view.innerHTML = `
    <div class="stack">
      <div class="stats">
        <div class="stat"><b>${due.length}</b><span>due now</span></div>
        <div class="stat"><b>${cards.length}</b><span>total cards</span></div>
        <div class="stat"><b>${learned}</b><span>learned (21+ day interval)</span></div>
      </div>

      <div class="card">
        <div class="row">
          <div><h2 style="margin:0">Review</h2><div class="small muted">Spaced repetition shows each card right before you'd forget it.</div></div>
          <span class="spacer"></span>
          ${topics.length > 1 ? `<select id="topicFilter" style="max-width:200px"><option value="">All topics</option>${topics.map(t => `<option>${esc(t)}</option>`).join('')}</select>` : ''}
          <button class="btn btn-primary" id="startReview" type="button" ${due.length ? '' : 'disabled'}>Study ${due.length} due</button>
          <button class="btn btn-ghost" id="cram" type="button" ${cards.length ? '' : 'disabled'} title="Review everything without changing the schedule">Cram all</button>
        </div>
      </div>

      <div class="card">
        <h2>Make cards with AI</h2>
        <div class="grid-2">
          <div class="field"><label for="cCount">How many</label>
            <select id="cCount"><option>10</option><option selected>20</option><option>30</option><option>50</option></select></div>
          <div class="field"><label for="cStyle">Style</label>
            <select id="cStyle">
              <option value="mixed">Mixed</option><option value="terms">Key terms</option>
              <option value="concepts">Concepts (why / how)</option><option value="clinical">Clinical scenarios</option>
            </select></div>
        </div>
        <div class="field"><label for="cFocus">Focus (optional)</label>
          <input type="text" id="cFocus" placeholder="e.g. Chapter 6 only, the skeletal system, Piaget's stages" /></div>
        <button class="btn btn-primary" id="genCards" type="button">Generate flashcards</button>
      </div>

      <details class="card">
        <summary><strong>Add a card yourself</strong></summary>
        <div class="stack" style="margin-top:12px">
          <input type="text" id="mFront" placeholder="Front (question)" />
          <textarea id="mBack" rows="2" placeholder="Back (answer)"></textarea>
          <div class="row"><input type="text" id="mTopic" placeholder="Topic (optional)" /><button class="btn" id="addCard" type="button">Add card</button></div>
        </div>
      </details>

      ${cards.length ? `
      <details class="card">
        <summary><strong>All cards</strong> <span class="muted small">(${cards.length})</span></summary>
        <div class="row" style="margin:10px 0"><span class="spacer"></span><button class="btn btn-ghost btn-sm" id="exportCards" type="button" title="Tab-separated, imports into Anki or Quizlet">Export for Anki / Quizlet</button></div>
        <table class="card-table"><tbody>
          ${cards.map(c => `<tr data-id="${c.id}">
            <td><strong>${esc(c.front)}</strong><div class="small muted">${esc(c.back)}</div></td>
            <td>${c.topic ? `<span class="pill">${esc(c.topic)}</span>` : ''}</td>
            <td><button class="icon-btn del" type="button" aria-label="Delete card" title="Delete">✕</button></td>
          </tr>`).join('')}
        </tbody></table>
      </details>` : ''}
    </div>`;

  $('#genCards', view).addEventListener('click', e => busy(e.currentTarget, 'Writing cards…', async () => {
    try {
      const made = await generate(nb, {
        count: Number($('#cCount', view).value),
        style: $('#cStyle', view).value,
        focus: $('#cFocus', view).value.trim(),
      });
      toast(`Added ${made.length} flashcards.`);
      refresh();
    } catch (err) { showError(err); }
  }));

  $('#addCard', view).addEventListener('click', async () => {
    const front = $('#mFront', view).value.trim();
    const back = $('#mBack', view).value.trim();
    if (!front || !back) return toast('Fill in both sides.');
    await makeCards(nb.id, [{ front, back, topic: $('#mTopic', view).value.trim() }], 'manual');
    toast('Card added.');
    refresh();
  });

  $('#exportCards', view)?.addEventListener('click', () => {
    const clean = s => s.replace(/[\t\n]+/g, ' ');
    download(`${slug(nb.name)}-flashcards.txt`, cards.map(c => `${clean(c.front)}\t${clean(c.back)}`).join('\n'), 'text/tab-separated-values');
  });

  $$('.card-table tr[data-id]', view).forEach(tr => $('.del', tr).addEventListener('click', async () => {
    if (!await confirmAction('Delete this card?')) return;
    await db.del('cards', tr.dataset.id);
    refresh();
  }));

  const filtered = list => {
    const t = $('#topicFilter', view)?.value;
    return t ? list.filter(c => c.topic === t) : list;
  };
  $('#topicFilter', view)?.addEventListener('change', () => {
    const n = filtered(due).length;
    const btn = $('#startReview', view);
    btn.textContent = `Study ${n} due`;
    btn.disabled = !n;
  });
  $('#startReview', view).addEventListener('click', () => reviewSession(view, filtered(due), { graded: true, onDone: refresh }));
  $('#cram', view).addEventListener('click', () => reviewSession(view, shuffle(filtered(cards)), { graded: false, onDone: refresh }));
}

function reviewSession(view, initial, { graded, onDone }) {
  // New cards first-seen in order; due reviews shuffled.
  let queue = graded ? [...initial.filter(isNew), ...shuffle(initial.filter(c => !isNew(c)))] : [...initial];
  let done = 0;
  const total = queue.length;
  let flipped = false;

  function onKey(e) {
    if (!document.body.contains(view.querySelector('.flip'))) return document.removeEventListener('keydown', onKey);
    if (e.target.matches('input, textarea, select')) return;
    if (e.key === ' ') { e.preventDefault(); flip(); }
    if (flipped) {
      const g = GRADES.find(x => x.key === e.key);
      if (g && graded) grade(g.g);
      if (!graded && (e.key === 'ArrowRight' || e.key === 'Enter')) next();
    }
  }
  document.addEventListener('keydown', onKey);

  function flip() {
    flipped = !flipped;
    $('.flip', view)?.classList.toggle('flipped', flipped);
    const after = $('#after', view);
    if (after) after.hidden = !flipped;
  }

  function grade(g) {
    const card = queue.shift();
    if (!card) return;
    const updated = schedule(card, g);
    if (g === 0) queue.push(updated); // see it again before the session ends
    else done++;
    paint(); // update the screen right away; save in the background
    db.put('cards', updated).catch(showError);
  }

  function next() { queue.shift(); done++; paint(); }

  function paint() {
    flipped = false;
    const card = queue[0];
    if (!card) {
      document.removeEventListener('keydown', onKey);
      view.innerHTML = `<div class="card empty"><div class="score">🎉</div><h2>Session complete</h2><p>You went through ${total} card${total === 1 ? '' : 's'}.</p><button class="btn btn-primary" id="back" type="button">Back to flashcards</button></div>`;
      $('#back', view).addEventListener('click', onDone);
      return;
    }
    view.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <button class="btn btn-ghost btn-sm" id="exit" type="button">← End session</button>
        <span class="spacer"></span><span class="muted small">${done} done · ${queue.length} left</span>
      </div>
      <div class="progress"><div style="width:${total ? Math.round((done / total) * 100) : 0}%"></div></div>
      <div class="flip" id="flip" tabindex="0" role="button" aria-label="Flip card">
        <div class="flip-inner">
          <div class="face front">${card.topic ? `<span class="pill">${esc(card.topic)}</span>` : ''}<div>${esc(card.front)}</div><span class="tip">Click or press Space to flip</span></div>
          <div class="face back">${card.topic ? `<span class="pill accent">${esc(card.topic)}</span>` : ''}<div>${esc(card.back)}</div></div>
        </div>
      </div>
      <div id="after" hidden>
        ${graded ? `<div class="grades">${GRADES.map(x => `<button class="btn" data-g="${x.g}" type="button">${x.label}<small>${previewLabel(card, x.g)} · key ${x.key}</small></button>`).join('')}</div>`
          : `<div class="row" style="margin-top:14px"><span class="spacer"></span><button class="btn btn-primary" id="nextCard" type="button">Next →</button></div>`}
      </div>`;
    $('#flip', view).addEventListener('click', flip);
    $('#exit', view).addEventListener('click', () => { document.removeEventListener('keydown', onKey); onDone(); });
    $$('[data-g]', view).forEach(b => b.addEventListener('click', () => grade(Number(b.dataset.g))));
    $('#nextCard', view)?.addEventListener('click', next);
  }

  paint();
}
