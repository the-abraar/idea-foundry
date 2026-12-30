// Small texts for the header and the board. Pure, so the tests can read them too.
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const one = (n) => String(Math.round(n * 10) / 10);

export const MODELS = [['claude-fable-5-2', 'Fable 5.2'], ['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-haiku-5-5', 'Haiku 5.5']];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export const WINDOWS = { five_hour: { name: '5-hour usage', length: 5 * HOUR }, seven_day: { name: '7-day usage', length: 7 * DAY } };

/** "3.5 of 5 hours left". After the reset the whole window is there again. */
export function timeLeft(key, resetsAt, now) {
  const { length } = WINDOWS[key], left = resetsAt > now ? Math.min(length, resetsAt - now) : length;
  if (left < HOUR) return `${Math.ceil(left / MIN)} min left`;
  if (length < DAY) return `${one(left / HOUR)} of ${length / HOUR} hours left`;
  return left < DAY ? `${one(left / HOUR)} hours left` : `${one(left / DAY)} of ${length / DAY} days left`;
}

const LINES = {
  forge: ['Chopping veggies', 'Peeling onions', 'Sharpening knives'],
  evidence: ['Tasting the broth', 'Checking the pantry'],
  business: ['Pricing the menu', 'Counting the till'],
  pm: ['Writing the recipe'],
  build: ['Baking', 'Frying things', 'Steaming momos', 'Kneading dough'],
  test: ['Taste test'],
  fix: ['Glazing', 'One more pinch of salt'],
  decision: ['Plating up'],
  merge: ['Pouring two pots into one'],
};

/** A kitchen line for a step. The same agent always gets the same one, so it does not flicker. */
export function kitchenLine(key, step) {
  const lines = LINES[/(^|\.)fix-/.test(key) ? 'fix' : step.stage] ?? ['Cooking'];
  let n = step.startedAt ?? 0;
  for (const c of key) n = (n * 31 + c.charCodeAt(0)) % 1_000_003;
  return lines[n % lines.length];
}
