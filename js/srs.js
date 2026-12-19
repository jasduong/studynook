// Simplified SM-2 spaced repetition.
// grade: 0 = Again, 1 = Hard, 2 = Good, 3 = Easy
const DAY = 86400000;
const MIN = 60000;

export function newCardFields() {
  return { ease: 2.5, interval: 0, reps: 0, lapses: 0, due: Date.now(), lastReviewed: null };
}

export function schedule(card, grade, now = Date.now()) {
  let { ease = 2.5, interval = 0, reps = 0, lapses = 0 } = card;
  let due;

  if (grade === 0) {
    reps = 0;
    lapses += 1;
    interval = 0;
    ease = Math.max(1.3, ease - 0.2);
    due = now + 10 * MIN; // see it again this session
  } else {
    reps += 1;
    if (reps === 1) interval = grade === 1 ? 0.5 : grade === 2 ? 1 : 3;
    else if (reps === 2) interval = grade === 1 ? 3 : grade === 2 ? 6 : 8;
    else {
      const mult = grade === 1 ? 1.2 : grade === 2 ? ease : ease * 1.3;
      interval = Math.max(Math.ceil(interval) + 1, Math.round(interval * mult));
    }
    if (grade === 1) ease = Math.max(1.3, ease - 0.15);
    if (grade === 3) ease = ease + 0.15;
    due = now + interval * DAY;
  }
  return { ...card, ease, interval, reps, lapses, due, lastReviewed: now };
}

/** Human-readable preview of what each grade would schedule. */
export function previewLabel(card, grade) {
  const next = schedule(card, grade);
  const ms = next.due - Date.now();
  if (ms < 60 * MIN) return `${Math.max(1, Math.round(ms / MIN))}m`;
  if (ms < DAY - 30 * MIN) return `${Math.round(ms / (60 * MIN))}h`;
  const days = Math.round(ms / DAY);
  if (days < 30) return `${days}d`;
  return `${Math.round(days / 30)}mo`;
}

export const isDue = (card, now = Date.now()) => (card.due ?? 0) <= now;
export const isNew = (card) => !card.lastReviewed;
export const isLearned = (card) => card.interval >= 21;
