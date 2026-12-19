import * as db from '../db.js';
import { callClaude, tutorSystem, sourcesAsText, textOf, extractJSON } from '../claude.js';
import { $, $$, esc, toast, showError, busy, fmtDate, shuffle } from '../ui.js';
import { enabledSources } from './sources.js';
import { makeCards } from './cards.js';

const LETTERS = 'ABCDEFG';

/** Topics missed most across recent quizzes, for "focus on my weak spots". */
function weakTopics(results) {
  const tally = {};
  for (const r of results.slice(-8)) for (const t of r.missedTopics || []) tally[t] = (tally[t] || 0) + 1;
  return Object.entries(tally).sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 6);
}

async function generate(nb, { count, difficulty, focus, weak }) {
  const sources = await enabledSources(nb.id);
  if (!sources.length) throw new Error('Add or turn on at least one source first.');

  const prompt = `Write a ${count}-question multiple-choice practice quiz from the sources below.
Difficulty: ${difficulty}. ${difficulty === 'exam-style' ? 'Mirror how a college instructor writes exam questions: application and "which of the following" items, not just recall.' : ''}
${focus ? `Focus on: ${focus}` : ''}
${weak.length ? `The student has been missing these topics, so weight about half the questions toward them: ${weak.join(', ')}.` : ''}
Rules:
- 4 options each, exactly one correct. Wrong options should be plausible (common misconceptions), not silly.
- Vary which letter is correct.
- "explanation": 1–3 sentences on why the answer is right and, briefly, why the tempting wrong answer is wrong.
- "topic": a 1–3 word label.
- Only test facts supported by the sources.
Return ONLY a JSON array: [{"question": "...", "options": ["...","...","...","..."], "answerIndex": 0, "explanation": "...", "topic": "..."}]

${sourcesAsText(sources)}`;

  const data = await callClaude({
    system: tutorSystem('You write practice quizzes. Output valid JSON only.'),
    messages: [{ role: 'user', content: prompt }],
    maxTokens: Math.min(16000, 500 + count * 320),
  });
  const qs = extractJSON(textOf(data));
  const valid = (Array.isArray(qs) ? qs : []).filter(q =>
    q.question && Array.isArray(q.options) && q.options.length >= 2 &&
    Number.isInteger(q.answerIndex) && q.answerIndex >= 0 && q.answerIndex < q.options.length);
  if (!valid.length) throw new Error('The quiz came back in an unexpected format. Try again.');
  // Re-shuffle options so the correct letter is well distributed.
  return valid.map(q => {
    const order = shuffle(q.options.map((_, i) => i));
    return { ...q, options: order.map(i => q.options[i]), answerIndex: order.indexOf(q.answerIndex) };
  });
}

export async function renderQuiz(view, nb, { refresh }) {
  const results = (await db.byNotebook('quizzes', nb.id)).sort((a, b) => a.at - b.at);
  const weak = weakTopics(results);

  view.innerHTML = `
    <div class="stack">
      <div class="card">
        <h2>New practice quiz</h2>
        <div class="grid-2">
          <div class="field"><label for="qCount">Questions</label>
            <select id="qCount"><option>5</option><option selected>10</option><option>15</option><option>25</option></select></div>
          <div class="field"><label for="qDiff">Difficulty</label>
            <select id="qDiff"><option value="warm-up">Warm-up (recall)</option><option value="exam-style" selected>Exam-style</option><option value="challenging">Challenging</option></select></div>
        </div>
        <div class="field"><label for="qFocus">Focus (optional)</label>
          <input type="text" id="qFocus" placeholder="e.g. muscle tissue types, Erikson's stages" /></div>
        ${weak.length ? `<label class="check"><input type="checkbox" id="qWeak" checked /> Focus on my weak spots: <span class="muted">${weak.map(esc).join(', ')}</span></label>` : ''}
        <div style="margin-top:12px"><button class="btn btn-primary" id="genQuiz" type="button">Start quiz</button></div>
      </div>

      ${results.length ? `
      <div class="card">
        <h2>History</h2>
        <div class="saved-list">
          ${results.slice().reverse().slice(0, 15).map(r => `
            <div class="saved-item" style="cursor:default">
              <span>${fmtDate(r.at)}${r.focus ? ` · <span class="muted">${esc(r.focus)}</span>` : ''}</span>
              <span class="pill ${r.score / r.total >= .8 ? 'accent' : r.score / r.total < .6 ? 'warn' : ''}">${r.score}/${r.total} · ${Math.round((r.score / r.total) * 100)}%</span>
            </div>`).join('')}
        </div>
      </div>` : ''}
    </div>`;

  $('#genQuiz', view).addEventListener('click', e => busy(e.currentTarget, 'Writing your quiz…', async () => {
    try {
      const focus = $('#qFocus', view).value.trim();
      const questions = await generate(nb, {
        count: Number($('#qCount', view).value),
        difficulty: $('#qDiff', view).value,
        focus,
        weak: $('#qWeak', view)?.checked ? weak : [],
      });
      takeQuiz(view, nb, questions, focus, refresh);
    } catch (err) { showError(err); }
  }));
}

function takeQuiz(view, nb, questions, focus, onDone) {
  let i = 0;
  const answers = [];

  function paint() {
    const q = questions[i];
    view.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <button class="btn btn-ghost btn-sm" id="quit" type="button">← Quit</button>
        <span class="spacer"></span><span class="muted small">Question ${i + 1} of ${questions.length}</span>
      </div>
      <div class="progress"><div style="width:${Math.round((i / questions.length) * 100)}%"></div></div>
      <div class="card">
        ${q.topic ? `<span class="pill">${esc(q.topic)}</span>` : ''}
        <h2 style="margin-top:10px">${esc(q.question)}</h2>
        <div class="options">${q.options.map((o, k) => `<button class="option" data-k="${k}" type="button"><b>${LETTERS[k]}</b><span>${esc(o)}</span></button>`).join('')}</div>
        <div id="feedback"></div>
      </div>`;
    $('#quit', view).addEventListener('click', onDone);
    $$('.option', view).forEach(b => b.addEventListener('click', () => choose(Number(b.dataset.k))));
  }

  function choose(k) {
    const q = questions[i];
    const correct = k === q.answerIndex;
    answers.push({ chosen: k, correct });
    $$('.option', view).forEach(b => {
      const bk = Number(b.dataset.k);
      b.disabled = true;
      if (bk === q.answerIndex) b.classList.add('correct');
      else if (bk === k) b.classList.add('wrong');
    });
    $('#feedback', view).innerHTML = `
      <div class="explain"><strong>${correct ? 'Correct!' : `Not quite. The answer is ${LETTERS[q.answerIndex]}.`}</strong> ${esc(q.explanation || '')}</div>
      <div class="row" style="margin-top:14px"><span class="spacer"></span>
        <button class="btn btn-primary" id="nextQ" type="button">${i + 1 < questions.length ? 'Next question →' : 'See results'}</button></div>`;
    const next = $('#nextQ', view);
    next.focus();
    next.addEventListener('click', () => { i++; i < questions.length ? paint() : finish(); });
  }

  async function finish() {
    const score = answers.filter(a => a.correct).length;
    const missed = questions.filter((_, k) => !answers[k].correct);
    const missedTopics = [...new Set(missed.map(q => q.topic).filter(Boolean))];
    await db.put('quizzes', { id: db.uid(), notebookId: nb.id, at: Date.now(), score, total: questions.length, focus, missedTopics });
    const pct = Math.round((score / questions.length) * 100);

    view.innerHTML = `
      <div class="card" style="text-align:center">
        <div class="score">${score}/${questions.length}</div>
        <p class="muted">${pct}% · ${pct >= 90 ? 'Excellent work.' : pct >= 75 ? 'Solid. Review the misses below.' : pct >= 60 ? 'Getting there. The misses below are where to spend time.' : 'Good to know where the gaps are. Turn the misses into flashcards.'}</p>
        <div class="row" style="justify-content:center">
          ${missed.length ? '<button class="btn btn-primary" id="toCards" type="button">Make flashcards from my misses</button>' : ''}
          <button class="btn" id="done" type="button">New quiz</button>
        </div>
      </div>
      ${missed.length ? `<div class="card"><h2>Review your misses</h2>${missed.map(q => `
        <div style="margin-bottom:16px">
          <strong>${esc(q.question)}</strong>
          <div class="small">Answer: <strong>${esc(q.options[q.answerIndex])}</strong></div>
          <div class="small muted">${esc(q.explanation || '')}</div>
        </div>`).join('')}</div>` : ''}`;
    $('#done', view).addEventListener('click', onDone);
    $('#toCards', view)?.addEventListener('click', async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      await makeCards(nb.id, missed.map(q => ({ front: q.question, back: `${q.options[q.answerIndex]}. ${q.explanation || ''}`.trim(), topic: q.topic })), 'quiz');
      btn.textContent = `Added ${missed.length} card${missed.length > 1 ? 's' : ''} ✓`;
      toast('Added to your flashcards. They are due now.');
    });
  }

  paint();
}
