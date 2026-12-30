// What the PM may change in the plan of an idea. Each function changes the idea and returns a line for the log, or throws the reason why not.
const RETEST = /\.(qa|ux|fix|decide)-/;
const SKIPPABLE = /(^|\.)(verify-[12]|pm-market|build-\d+|fix-\d+|defender-\d+)$/;
const finished = (s) => ['done', 'skipped'].includes(s?.status);
const no = (text) => { throw new Error(text); };
const find = (idea, key) => idea.proposals.find((p) => p.key === key || p.slug === key) ?? no(`There is no proposal "${key ?? ''}".`);
const rounds = (n) => (Number.isInteger(n) && n >= 1 && n <= 10 ? n : no('"rounds" must be 1 to 10.'));
const order = (c) => ({ instructions: c.instructions ?? '', model: c.model ?? '', effort: c.effort ?? '' });
const cycle = (idea, p) => idea.extraCycles[p.key] ?? 0;

function forget(idea, keys) {
  if (!keys.length) return;
  for (const k of keys) { idea.spent += idea.steps[k].cost ?? 0; delete idea.steps[k]; }
  idea.epoch++; // this copy is now newer than one with more finished steps
}
function reopen(idea) {
  Object.assign(idea, { selected: false, proposals: [], overrides: {}, extraCycles: {} });
  Object.assign(idea.plan, { tests: {}, tasks: {}, dropped: {}, skips: {} });
}

const CHANGES = {
  research(idea, c, settings) {
    if (settings.chain !== 'pm') no('The owner has fixed the kind of research in the settings.');
    if (Object.keys(idea.steps).length) no('The research has begun.');
    if (!['long', 'short'].includes(c.research)) no('"research" must be long or short.');
    idea.chain = c.research;
    return `${c.research === 'long' ? 'Long' : 'Short'} research`;
  },
  review_rounds(idea, c) {
    if (idea.chain === 'short') no('The short research has no review rounds. Use extra_agent, or redo the step "check".');
    if (Object.entries(idea.steps).some(([k, s]) => s.proposal && !/custom-/.test(k))) no('The research is closed: work on the proposals has begun. Use redo on a research step.');
    idea.plan.reviews = rounds(c.rounds);
    if (idea.selected) reopen(idea);
    return `Research gets ${c.rounds} review round${c.rounds === 1 ? '' : 's'} in total`;
  },
  test_rounds(idea, c) {
    const p = find(idea, c.proposal);
    if (finished(idea.steps[`${p.key}.decide-${cycle(idea, p)}`])) no('The decision has been made. Use another_cycle.');
    idea.plan.tests[p.key] = rounds(c.rounds);
    return `${p.title}: ${c.rounds} test round${c.rounds === 1 ? '' : 's'} in total`;
  },
  another_cycle(idea, c) {
    const p = find(idea, c.proposal);
    if (!finished(idea.steps[`${p.key}.decide-${cycle(idea, p)}`])) no('There is no decision yet.');
    idea.extraCycles[p.key] = cycle(idea, p) + 1;
    delete idea.plan.tests[p.key];
    p.outcome = null;
    idea.orders[`${p.key}.fix-cycle-${idea.extraCycles[p.key]}`] = order(c);
    return `${p.title}: one more round of fixing, testing and deciding`;
  },
  redo(idea, c) {
    const all = Object.keys(idea.steps), at = all.indexOf(c.step), s = idea.steps[c.step];
    if (at < 0 || /merge-|custom-/.test(c.step)) no(`"${c.step ?? ''}" is not a step that can be done again.`);
    const p = s.proposal && find(idea, s.proposal);
    const before = (k) => { const n = all.indexOf(`${p.key}.${k}`); return n < 0 || at <= n; };
    forget(idea, all.slice(at).filter((k) => !/(^|\.)(merge|custom)-/.test(k) && (!p || k.startsWith(`${p.key}.`))));
    if (!p) { reopen(idea); idea.plan.reviews = null; } else {
      Object.assign(p, { outcome: null, error: null });
      idea.extraCycles[p.key] = 0;
      delete idea.plan.tests[p.key];
      if (before('pm-plan')) delete idea.plan.tasks[p.key];
      if (before('business')) delete idea.overrides[p.key];
      for (const k of Object.keys(idea.plan.skips)) if (!idea.steps[k] && k.startsWith(`${p.key}.`)) delete idea.plan.skips[k];
    }
    idea.orders[c.step] = { ...order(c), instructions: `This step is being done again, because: ${c.why}. Files from the earlier version may still be there: bring them up to date or replace them, and leave nothing in them that is no longer true.\n${c.instructions ?? ''}`.trim() };
    return `Again from "${s.label}"${p ? ` for ${p.title}` : ''}`;
  },
  skip(idea, c) {
    if (!SKIPPABLE.test(c.step ?? '')) no(`"${c.step ?? ''}" cannot be left out.`);
    if (finished(idea.steps[c.step])) no(`"${c.step}" is finished.`);
    idea.plan.skips[c.step] = c.why;
    return `Leave out ${c.step}`;
  },
  add_task(idea, c) {
    const p = find(idea, c.proposal);
    if (!finished(idea.steps[`${p.key}.pm-plan`])) no('There is no build plan yet. Redo or instruct the planning step instead.');
    if (!c.name || !c.instructions) no('A task needs "name" and "instructions".');
    (idea.plan.tasks[p.key] ??= []).push({ title: c.name, detail: c.instructions, accept: c.accept || 'It works as described and app/check.sh passes.' });
    const stale = Object.keys(idea.steps).filter((k) => k.startsWith(`${p.key}.`) && RETEST.test(k));
    if (stale.length) { forget(idea, stale); idea.extraCycles[p.key] = 0; delete idea.plan.tests[p.key]; }
    p.outcome = null;
    return `${p.title}: one more task, "${c.name}"`;
  },
  extra_agent(idea, c) {
    const p = c.proposal ? find(idea, c.proposal) : null;
    if (!c.name || !c.instructions) no('An extra agent needs "name" and "instructions".');
    const used = [...Object.keys(idea.steps), ...idea.extras.map((x) => x.key)].map((k) => Number(k.match(/custom-(\d+)$/)?.[1] ?? 0));
    const key = `${p ? `${p.key}.` : ''}custom-${Math.max(0, ...used) + 1}`, name = c.name.slice(0, 80);
    idea.extras.push({ key, proposal: p?.key, name, instructions: c.instructions });
    idea.orders[key] = { ...order(c), instructions: '' };
    return `Extra agent: ${name}`;
  },
  drop_proposal(idea, c) {
    const p = find(idea, c.proposal);
    idea.plan.dropped[p.key] = c.why;
    Object.assign(p, { outcome: 'dropped', error: null });
    return `Stop working on ${p.title}`;
  },
  build_anyway(idea, c) {
    const p = find(idea, c.proposal);
    if (!['not_viable', 'dropped'].includes(p.outcome)) no('That proposal has not been stopped.');
    if (idea.steps[`${p.key}.business`]?.result?.viable === 'no') idea.overrides[p.key] = true;
    delete idea.plan.dropped[p.key];
    p.outcome = null;
    return `Go on with ${p.title}`;
  },
};

export function change(idea, c, settings) {
  if (!Object.hasOwn(CHANGES, c.do)) no(`Unknown change "${c.do}".`);
  return `${CHANGES[c.do](idea, c, settings)}. ${c.why ?? ''}`.trim();
}

/** Would this change make the work of the agent on step `key` useless? */
export function touches(idea, c, key) {
  const s = idea.steps[key];
  if (c.do === 'drop_proposal') return Boolean(s?.proposal) && idea.proposals.find((p) => p.key === c.proposal || p.slug === c.proposal)?.key === s.proposal;
  if (c.do === 'skip') return c.step === key;
  if (c.do !== 'redo' || !idea.steps[c.step]) return false;
  return !idea.steps[c.step].proposal || idea.steps[c.step].proposal === s?.proposal;
}
