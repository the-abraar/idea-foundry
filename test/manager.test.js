// The PM. The fake one goes along with the recipe, except for what a test puts in: `AT step {json}` in the idea, or a message `PM{json}`.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

process.env.TRACON_URL = 'http://127.0.0.1:9';
process.env.CLAUDE_BIN = join(import.meta.dirname, 'fake-claude.js');
const { Engine } = await import('../lib/engine.js');
const manager = await import('../lib/manager.js');
const progress = await import('../lib/progress.js');

function setup(settings = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kitchen-'));
  writeFileSync(join(root, 'owner.md'), 'The owner.\n');
  const read = (f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8').trim().split('\n').map(JSON.parse) : []);
  const engine = new Engine(root, { poll: 20, online: async () => true });
  engine.updateSettings({ maxProposals: 2, ...settings });
  return { root, engine, calls: () => read('calls.jsonl'), turns: () => read('manager.jsonl') };
}
async function until(what, ok) {
  for (let i = 0; i < 4000; i++) { if (ok()) return; await sleep(20); }
  throw new Error(`timed out: ${typeof what === 'function' ? what() : what}`);
}
const quiet = (engine, idea) => until(() => `${idea.status} ${idea.error} ${idea.pm.error}`, () => !['queued', 'running'].includes(idea.status) && !engine.running.size && !engine.thinking.size && !idea.pm.inbox.some(manager.fromOwner));
const at = (step, o) => `AT ${step} ${JSON.stringify(o)}`;
const pm = (o) => `PM${JSON.stringify(o)}`;
const ran = (idea) => Object.keys(idea.steps).filter((k) => idea.steps[k].status === 'done');
const git = (engine, idea, ...a) => execFileSync('git', a, { cwd: engine.repo(idea), encoding: 'utf8' }).trim();
const change = (o) => ({ why: 'because', ...o });

describe('the PM', { concurrency: 4 }, () => {
test('is asked before every agent, can only read, and chooses model, effort and instructions', async () => {
  const { engine, calls, turns } = setup();
  const idea = await engine.addIdea(['PROMPTS HOPELESS',
    at('developer', { decisions: [{ title: 'Sell to shops', why: 'They pay', replaces: '' }] }),
    at('critic-1', { next: { go: 'continue', model: 'claude-haiku-5-5', effort: 'high', instructions: 'Look at the price.' } })].join('\n'));
  await quiet(engine, idea);
  assert.equal(idea.status, 'no_survivor');
  assert.equal(turns().length, calls().length + 1, 'and once more at the end');
  assert.ok(turns().every((t) => t.tools === 'Read,Glob,Grep'));
  const [developer, critic, reviewer] = calls();
  assert.deepEqual([critic.effort, idea.steps['critic-1'].model, idea.steps['critic-1'].effort], ['high', 'claude-haiku-5-5', 'high']);
  assert.match(critic.prompt, /Look at the price\./);
  assert.match(critic.prompt, /Decisions in force[^]*Sell to shops/);
  assert.equal(developer.effort, undefined);
  assert.doesNotMatch(reviewer.prompt, /Look at the price\.$/m, 'instructions are for one agent');
});

test('a model fixed by the owner wins over the choice of the PM', async () => {
  const { engine } = setup({ model: 'claude-sonnet-5-6' });
  const idea = await engine.addIdea(`HOPELESS\n${at('developer', { next: { model: 'claude-haiku-5-5' } })}`);
  await quiet(engine, idea);
  assert.equal(idea.steps.developer.model, 'claude-sonnet-5-6');
});

test('answers while an agent works; only "replan" stops that agent', async () => {
  const { engine, calls } = setup();
  const idea = await engine.addIdea('SLUGGISH HOPELESS');
  await until('developer', () => calls().length === 1);
  engine.tell(idea, 'message', 'How is it going?');
  await until('answer', () => idea.pm.chat.length === 2);
  assert.deepEqual(idea.pm.chat.map((c) => c.who), ['you', 'pm']);
  assert.equal(idea.steps.developer.status, 'running');
  engine.tell(idea, 'message', `Change of plan ${pm({ next: { go: 'replan' } })}`);
  await quiet(engine, idea);
  assert.equal(idea.status, 'no_survivor');
  assert.equal(calls().filter((c) => c.role === 'Developer').length, 2, 'stopped, and started again');
  assert.ok(idea.pm.log.some((l) => /Stopped "Developer"/.test(l.text)));
});

test('a vital question stops this idea and not the next one; the answer starts it again', async () => {
  const { engine, turns } = setup();
  const ask = (pause, question) => ({ question, why: 'w', options: ['A', 'B'], meanwhile: 'm', urgency: 'now', importance: pause ? 'vital' : 'normal', pause });
  const idea = await engine.addIdea(`HOPELESS\n${at('developer', { questions: [ask(false, 'Which colour?')] })}\n${at('critic-1', { questions: [ask(true, 'Is this legal?')] })}`);
  const next = await engine.addIdea('HOPELESS next');
  await quiet(engine, next);
  assert.equal(next.status, 'no_survivor');
  assert.equal(idea.status, 'waiting');
  assert.deepEqual(ran(idea), ['developer'], 'the small question did not stop it');
  const restarted = new Engine(engine.root, { poll: 20, online: async () => true }), same = restarted.ideas.get(idea.id);
  restarted.tick();
  assert.equal(same.status, 'waiting', 'also after a restart');
  const q = same.pm.questions.find((x) => x.pause);
  restarted.answer(same, q.id, 'Yes, it is.');
  assert.throws(() => restarted.answer(same, q.id, 'No'), /settled/);
  await until('done', () => same.status === 'no_survivor');
  await quiet(restarted, same);
  assert.ok(turns().some((t) => /OWNER ANSWERED: "Is this legal\?" Yes, it is\./.test(t.prompt)));
});

test('an answer that comes while the idea is being saved still starts it', async () => {
  const { engine } = setup();
  const q = { question: 'Go?', why: '', options: [], meanwhile: '', urgency: 'now', importance: 'vital', pause: true };
  const idea = await engine.addIdea(`HOPELESS\n${at('developer', { questions: [q] })}`);
  await quiet(engine, idea);
  const saving = engine.exclusive(idea, () => sleep(1500));
  engine.answer(idea, idea.pm.questions[0].id, 'Yes');
  await saving;
  await until('done', () => idea.status === 'no_survivor');
});

test('the owner can only add; every later agent hears it, and IDEA.md stays as it was', async () => {
  const { engine, calls } = setup();
  const idea = await engine.addIdea('PROMPTS SLUGGISH HOPELESS');
  await until('developer', () => calls().length === 1);
  engine.tell(idea, 'addition', 'It must work offline.');
  await quiet(engine, idea);
  assert.equal(git(engine, idea, 'show', 'HEAD:IDEA.md'), 'PROMPTS SLUGGISH HOPELESS');
  assert.equal(git(engine, idea, 'show', 'HEAD:additions/1.md'), 'It must work offline.');
  assert.match(calls().find((c) => c.role === 'Critic').prompt, /It wins over the brief[^]*It must work offline\./);
  engine.tell(idea, 'addition', 'And in Bangla.');
  await until('second file', () => existsSync(join(engine.repo(idea), 'additions/2.md')));
  await quiet(engine, idea);
  assert.equal(idea.status, 'no_survivor', 'a plain answer starts nothing');
  assert.equal(git(engine, idea, 'status', '--porcelain'), '');
});

test('decides the number of rounds, both ways', async () => {
  const { engine } = setup({ maxProposals: 5 });
  const idea = await engine.addIdea(['Rounds', at('defender-1', { changes: [change({ do: 'review_rounds', rounds: 1 })] }),
    at('p2.evidence', { changes: [change({ do: 'drop_proposal', proposal: 'p1' })] }),
    at('p2.fix-1', { changes: [change({ do: 'test_rounds', proposal: 'p2', rounds: 1 })] })].join('\n'));
  await quiet(engine, idea);
  assert.equal(idea.error, null);
  assert.ok(!idea.steps['reviewer-2'], 'research ends after one review');
  assert.equal(idea.proposals[0].outcome, 'dropped');
  assert.ok(idea.steps['p2.decide-0'] && !idea.steps['p2.fix-1'] && !idea.steps['p2.qa-2'], 'and the tests after one round');

  const more = await engine.addIdea(['More', at('p1.evidence', { changes: [change({ do: 'review_rounds', rounds: 4 })] }), at('p2.decide-0', { changes: [change({ do: 'test_rounds', proposal: 'p2', rounds: 3 })] })].join('\n'));
  await quiet(engine, more);
  assert.equal(more.error, null);
  assert.ok(more.steps['reviewer-4'] && !more.steps['reviewer-5']);
  assert.ok(more.steps['p2.qa-3'] && !more.steps['p2.qa-4']);
});

test('does a step again with everything after it, and a restart does not bring the old work back', async () => {
  const { engine, calls } = setup();
  const idea = await engine.addIdea('PROMPTS again');
  await quiet(engine, idea);
  assert.equal(idea.status, 'done');
  const before = calls().length, first = idea.steps['p2.pm-market'].startedAt, spent = Object.values(idea.steps).reduce((a, s) => a + s.cost, 0);
  engine.tell(idea, 'message', pm({ changes: [change({ do: 'redo', step: 'p2.pm-plan', instructions: 'Leave out the login.' })], next: { go: 'stop' } }));
  await quiet(engine, idea);
  assert.ok(!idea.steps['p2.pm-plan'] && !idea.steps['p2.decide-0'] && idea.steps['p2.pm-market']);
  const restarted = new Engine(engine.root, { poll: 20, online: async () => true }), same = restarted.ideas.get(idea.id);
  assert.ok(!same.steps['p2.pm-plan'], 'the older progress in the repository has more finished steps, and still loses');
  restarted.requeue(same);
  await until('done', () => same.status === 'done');
  await quiet(restarted, same);
  assert.equal(same.steps['p2.pm-market'].startedAt, first);
  assert.match(calls()[before].prompt, /being done again, because: because[^]*Leave out the login\./);
  const total = Object.values(same.steps).reduce((a, s) => a + s.cost, same.spent);
  assert.ok(total > spent, 'the cost of the replaced work is not forgotten');
});

test('leaves out a step, adds a task, sends an extra agent, and goes on after the end', async () => {
  const { engine, calls } = setup();
  const idea = await engine.addIdea(['PROMPTS extra', at('p2.verify-1', { changes: [change({ do: 'skip', step: 'p2.verify-1' }), change({ do: 'skip', step: 'p2.qa-1' })] }),
    at('p2.build-1', { changes: [change({ do: 'extra_agent', proposal: 'p2', name: 'Icon maker', instructions: 'Draw an icon in proposals/2-second/icon.svg.', effort: 'low' })] })].join('\n'));
  await quiet(engine, idea);
  assert.equal(idea.error, null);
  assert.equal(idea.steps['p2.verify-1'].status, 'skipped');
  assert.equal(idea.steps['p2.qa-1'].status, 'done', 'a test cannot be left out');
  assert.ok(idea.pm.log.some((l) => /^Not possible: skip/.test(l.text)));
  assert.deepEqual([idea.steps['p2.custom-1'].label, idea.steps['p2.custom-1'].effort], ['Icon maker', 'low']);
  assert.match(calls().find((c) => c.role === 'Icon maker').prompt, /Draw an icon/);

  const qa = idea.steps['p2.qa-1'].startedAt;
  engine.tell(idea, 'message', pm({ changes: [change({ do: 'add_task', proposal: 'p2', name: 'Export', instructions: 'Export to CSV.' })], next: { go: 'continue' } }));
  await until('second task', () => idea.steps['p2.build-2']);
  await quiet(engine, idea);
  assert.equal(idea.status, 'done');
  assert.ok(idea.steps['p2.qa-1'].startedAt > qa, 'new code is tested again');
  engine.tell(idea, 'message', pm({ changes: [change({ do: 'another_cycle', proposal: 'p2', instructions: 'Fix the font.' })], next: { go: 'continue' } }));
  await until('cycle', () => idea.steps['p2.decide-1']);
  await quiet(engine, idea);
  assert.match(calls().findLast((c) => c.role === 'Coder').prompt, /Fix the font\./);
});

test('the limit on agent runs asks the owner', async () => {
  const { engine, calls } = setup({ maxAgents: 2 });
  const idea = await engine.addIdea('HOPELESS');
  await quiet(engine, idea);
  assert.deepEqual([idea.status, calls().length], ['waiting', 2]);
  const q = idea.pm.questions[0];
  engine.answer(idea, q.id, q.options[0]);
  await until('done', () => idea.status === 'no_survivor');
});

test('a PM that never settles does not run for ever, and one that dies fails the idea', async () => {
  const { engine } = setup();
  const say = (rounds) => ({ changes: [change({ do: 'review_rounds', rounds })] });
  const idea = await engine.addIdea(`DITHER\n${at('defender-1', say(1))}\n${at('p1.evidence', say(5))}`);
  await quiet(engine, idea);
  assert.equal(idea.status, 'failed');
  assert.match(idea.error, /6 times without starting an agent/);
  assert.deepEqual(ran(idea), ['developer', 'critic-1', 'reviewer-1']);
  const dead = await engine.addIdea('NOPM');
  await quiet(engine, dead);
  assert.match(dead.error, /^PM: boom/);
});

test('memories: for one idea, for every idea, and forgotten', async () => {
  const { engine, root, turns } = setup();
  const idea = await engine.addIdea('HOPELESS');
  await quiet(engine, idea);
  engine.tell(idea, 'message', pm({ remember: [{ text: 'Write to me in Bangla', where: 'every_idea' }, { text: 'No ads here', where: 'this_idea' }] }));
  await quiet(engine, idea);
  const other = await engine.addIdea('HOPELESS other');
  await quiet(engine, other);
  const last = () => turns().at(-1).prompt;
  assert.match(last(), /Write to me in Bangla/); assert.doesNotMatch(last(), /No ads here/);
  assert.equal(new Engine(root, { poll: 20 }).memory.length, 1);
  engine.forget(idea, engine.memory[0].id);
  engine.forget(idea, idea.pm.memory[0].id);
  engine.tell(idea, 'message', 'Hello');
  await quiet(engine, idea);
  assert.doesNotMatch(last().split('# Conversation')[0], /Bangla|No ads/);
});
});

const answer = { reply: '', status: '', interim: [], log: [], decisions: [], remove_decisions: [], questions: [], close_questions: [], remember: [], forget: [], changes: [] };
test('a changed or removed decision stays on record', () => {
  const idea = { pm: manager.blank() }, one = (title, replaces = '') => ({ ...answer, decisions: [{ title, why: 'w', replaces }] });
  manager.take(idea, one('Web app'), []);
  manager.take(idea, one('Phone app', idea.pm.decisions[0].id), []);
  assert.deepEqual(idea.pm.decisions.map((d) => [d.title, d.state]), [['Web app', 'changed'], ['Phone app', 'active']]);
  assert.equal(idea.pm.decisions[0].by, idea.pm.decisions[1].id);
  manager.take(idea, { ...answer, remove_decisions: [{ id: idea.pm.decisions[1].id, why: 'no app at all' }] }, []);
  assert.deepEqual(idea.pm.decisions.map((d) => d.state), ['changed', 'removed']);
});

test('two notebooks become one; the conversation is not sent, and strange fields are not taken', () => {
  const a = manager.blank(), b = manager.blank();
  a.chat.push(manager.entry('c', { who: 'you', text: 'SECRET' }));
  a.decisions.push(manager.entry('d', { title: 'x', why: '', state: 'active' }));
  b.decisions.push({ ...a.decisions[0], state: 'removed', changedAt: 5 }, manager.entry('d', { title: 'y', why: '', state: 'active' }));
  const both = manager.combine(a, b);
  assert.deepEqual(both.decisions.map((d) => [d.title, d.state]).sort(), [['x', 'removed'], ['y', 'active']]);
  assert.equal(both.chat.length, 1);
  assert.doesNotMatch(JSON.stringify(manager.portable(a)), /SECRET/);
  const bad = progress.parse(JSON.stringify({ steps: {}, proposals: [], pm: { decisions: [{ id: '"><img', title: 'z' }, { id: 'd-01234567', title: { a: 1 } }], log: 5 }, plan: { tests: { p1: 99, '../x': 2 } } }));
  assert.deepEqual(bad.pm.decisions, [{ id: 'd-01234567', at: 0 }]);
  assert.deepEqual([bad.pm.log, bad.plan.tests], [[], {}]);
});

test('an idea from before there was a PM goes on', async () => {
  const { engine, root } = setup();
  const idea = await engine.addIdea('HOPELESS');
  await quiet(engine, idea);
  const file = join(root, 'data/state', `${idea.id}.json`), old = JSON.parse(readFileSync(file, 'utf8')), inside = join(engine.repo(idea), progress.FILE), kept = JSON.parse(readFileSync(inside, 'utf8'));
  for (const o of [old, kept]) for (const k of ['pm', 'plan', 'orders', 'extras', 'pending', 'fails', 'epoch', 'spent', 'runs', 'extraRuns']) delete o[k];
  delete old.steps['reviewer-1']; delete kept.steps['reviewer-1'];
  old.status = 'stopped';
  writeFileSync(file, JSON.stringify(old)); writeFileSync(inside, JSON.stringify(kept));
  const next = new Engine(root, { poll: 20, online: async () => true }), same = next.ideas.get(idea.id);
  assert.equal(same.runs, 2);
  next.requeue(same);
  await until('done', () => same.status === 'no_survivor');
});
