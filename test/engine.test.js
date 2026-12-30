import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

process.env.TRACON_URL = 'http://127.0.0.1:9'; // nothing listens there
process.env.CLAUDE_BIN = join(import.meta.dirname, 'fake-claude.js');
const { Engine, slugify } = await import('../lib/engine.js');

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'kitchen-'));
  writeFileSync(join(root, 'owner.md'), 'The owner.\n');
  const calls = () => (existsSync(join(root, 'calls.jsonl')) ? readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) : []);
  return { root, engine: new Engine(root, { poll: 20, online: async () => true }), calls };
}
async function settled(engine, ...ideas) {
  for (let i = 0; i < 4000; i++) {
    if (ideas.every((x) => !['queued', 'running'].includes(x.status)) && !engine.running.size) return;
    await sleep(20);
  }
  throw new Error('timed out');
}
const subjects = (engine, idea) => execFileSync('git', ['log', '--reverse', '--format=%s'], { cwd: engine.repo(idea), encoding: 'utf8' }).trim().split('\n');

describe('engine', { concurrency: true }, () => {
test('one idea: ranked proposals, the money gate, fix rounds, and a commit for every file', async () => {
  const { engine } = setup();
  engine.updateSettings({ maxProposals: 5 });
  const idea = await engine.addIdea('A bike app\nwith two lines');
  await settled(engine, idea);
  assert.equal(idea.error, null);
  assert.equal(idea.status, 'done');
  assert.deepEqual(idea.proposals.map((p) => [p.slug, p.outcome]), [['best', 'not_viable'], ['second', 'needs_work'], ['broken', 'needs_work']], 'the maximum is not a target');
  assert.ok(!idea.steps['p1.pm-market'], 'an unviable proposal is not built');
  assert.ok(idea.steps['p2.fix-1'] && idea.steps['p2.qa-2'] && !idea.steps['p2.qa-3'], 'fails QA once, is fixed, then passes');
  const log = subjects(engine, idea);
  assert.equal(log[0], 'idea: raw idea, as dropped');
  assert.equal(execFileSync('git', ['show', 'HEAD~' + (log.length - 1) + ':IDEA.md'], { cwd: engine.repo(idea), encoding: 'utf8' }), 'A bike app\nwith two lines\n');
  for (const doc of ['BRAND', 'COMPETITORS', 'PRD_MVP', 'TEST_CASES']) assert.equal(log.filter((l) => l === `pm [second]: proposals/2-second/docs/${doc}.md`).length, 1);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: engine.repo(idea), encoding: 'utf8' }), '');

  idea.overrides.p1 = true;
  idea.extraCycles.p2 = 1;
  const before = idea.steps['p2.build-1'].startedAt;
  engine.requeue(idea);
  await settled(engine, idea);
  assert.equal(idea.proposals[0].outcome, 'needs_work', 'the owner can build it anyway');
  assert.ok(idea.steps['p2.fix-cycle-1'] && idea.steps['p2.decide-1']);
  assert.equal(idea.steps['p2.build-1'].startedAt, before, 'finished steps are not run again');
});

test('"go to market" is not possible while QA fails', async () => {
  const { engine } = setup();
  engine.updateSettings({ mode: 'parallel' });
  const good = await engine.addIdea('EAGER'), bad = await engine.addIdea('EAGER BUGGY'); // the agent says "gtm" whenever it may
  await settled(engine, good, bad);
  assert.equal(good.proposals[1].outcome, 'gtm');
  assert.ok(bad.steps['p2.qa-3'] && !bad.steps['p2.qa-4']);
  assert.equal(bad.proposals[1].outcome, 'needs_work');
});

test('the short chain: one researcher and one checker, then the same pipeline', async () => {
  const { engine, calls } = setup();
  engine.updateSettings({ chain: 'short', mode: 'parallel' });
  const idea = await engine.addIdea('An idea'), none = await engine.addIdea('HOPELESS');
  await settled(engine, none);
  engine.updateSettings({ chain: 'long' }); // no effect on an idea that has started
  await settled(engine, idea);
  assert.equal(idea.error, null);
  assert.deepEqual(idea.proposals.map((p) => [p.slug, p.outcome]), [['best', 'not_viable'], ['second', 'needs_work']]);
  assert.deepEqual(calls().filter((c) => c.idea === 'An idea').slice(0, 3).map((c) => c.role), ['Researcher', 'Checker', 'decide whether building this makes financial sense']);
  assert.match(readFileSync(join(engine.repo(idea), 'proposals/2-second/PROPOSAL.md'), 'utf8'), /^# second/);
  assert.equal(none.status, 'no_survivor');
  assert.match(readFileSync(join(engine.repo(none), 'README.md'), 'utf8'), /forge\/check\.md/);
});

test('research without its file is done again', async () => {
  const { engine } = setup();
  engine.updateSettings({ chain: 'short' });
  const idea = await engine.addIdea('LOSTFILE HOPELESS');
  await settled(engine, idea);
  assert.equal(idea.status, 'failed');
  assert.match(idea.error, /for weak/);
  engine.requeue(idea);
  await settled(engine, idea);
  assert.equal(idea.status, 'no_survivor');
});

test('no survivor ends the run', async () => {
  const { engine } = setup();
  const idea = await engine.addIdea('HOPELESS');
  await settled(engine, idea);
  assert.equal(idea.status, 'no_survivor');
  assert.match(readFileSync(join(engine.repo(idea), 'README.md'), 'utf8'), /No proposal survived/);
});

test('a missing file is retried with the reason; a dead agent fails the idea, and the next idea still runs', async () => {
  const { engine, calls, root } = setup();
  const forgetful = await engine.addIdea('FORGETFUL'), crash = await engine.addIdea('CRASH'), next = await engine.addIdea('HOPELESS');
  await settled(engine, forgetful, crash, next);
  assert.equal(forgetful.status, 'done');
  assert.ok(calls().some((c) => c.idea === 'FORGETFUL' && c.role === 'Critic' && c.retry));
  assert.equal(crash.status, 'failed');
  assert.match(crash.error, /Critic, round 1: boom/);
  assert.equal(next.status, 'no_survivor');

  writeFileSync(join(root, 'heal'), '');
  const restarted = new Engine(root, { poll: 20, online: async () => true });
  const again = restarted.ideas.get('crash');
  restarted.requeue(again);
  await settled(restarted, again);
  assert.equal(again.status, 'done');
  assert.equal(calls().filter((c) => c.idea === 'CRASH' && c.role === 'Developer').length, 1, 'resumed after the last finished step');
});

test('a usage limit waits for the reset and is not a failure', async () => {
  const { engine, calls } = setup();
  const idea = await engine.addIdea('LIMIT HOPELESS');
  await settled(engine, idea);
  assert.equal(idea.status, 'no_survivor');
  const [first, second] = calls();
  assert.ok(second.t - first.t > 500);
});

test('sequential runs one idea at a time, parallel overlaps, stop ends the agent', async () => {
  const { engine, calls } = setup();
  const a = await engine.addIdea('PAR one'), b = await engine.addIdea('PAR two');
  await settled(engine, a, b);
  let order = calls().map((c) => c.idea);
  assert.equal(order.indexOf('PAR two'), order.lastIndexOf('PAR one') + 1);

  engine.updateSettings({ mode: 'parallel', parallel: 2 });
  const c = await engine.addIdea('PAR three'), d = await engine.addIdea('PAR four');
  await settled(engine, c, d);
  order = calls().map((x) => x.idea);
  assert.ok(order.indexOf('PAR four') < order.lastIndexOf('PAR three'));

  const slow = await engine.addIdea('SLOW');
  await sleep(500);
  engine.stop(slow);
  await settled(engine, slow);
  assert.equal(slow.status, 'stopped');
});

test('a closed lid or lost internet does not use up the attempts', async () => {
  const { engine, root, calls } = setup();
  let online = false;
  engine.online = async () => online;
  const idea = await engine.addIdea('CRASH HOPELESS');
  const critics = () => calls().filter((c) => c.role === 'Critic').length;
  for (let i = 0; i < 1000 && !critics(); i++) await sleep(20);
  await sleep(1000);
  assert.equal(idea.status, 'running', 'waits while offline');
  assert.equal(critics(), 1, 'and starts no agents meanwhile');
  engine.lastBeat -= 3_600_000; // asleep for an hour
  engine.beat();
  assert.ok(Date.now() - engine.wokeAt < 1000);
  online = true;
  writeFileSync(join(root, 'heal'), '');
  await settled(engine, idea);
  assert.equal(idea.status, 'no_survivor');
});

test('a full account blocks only itself; agents record the account and model they used', async () => {
  const { engine } = setup();
  engine.updateSettings({ account: '.claude-a', model: 'claude-haiku-5-5' });
  engine.onUsage('.claude-a', { unifiedWindows: { five_hour: { utilization: 0.95, resetsAt: Date.now() / 1000 + 3600 } } });
  const idea = await engine.addIdea('HOPELESS');
  await sleep(200);
  assert.equal(engine.blockedBy().name, 'five_hour');
  assert.deepEqual(idea.steps, {});
  engine.updateSettings({ account: '.claude-b' });
  await settled(engine, idea);
  assert.equal(idea.status, 'no_survivor');
  assert.deepEqual([idea.steps.developer.account, idea.steps.developer.model], ['.claude-b', 'claude-haiku-5-5']);
});

test('the maximum cuts the list, best first', async () => {
  const { engine } = setup();
  engine.updateSettings({ maxProposals: 1 });
  const idea = await engine.addIdea('An idea');
  await settled(engine, idea);
  assert.deepEqual(idea.proposals.map((p) => p.slug), ['best']);
});

test('same first line gives separate repositories; odd names stay inside', async () => {
  const { engine } = setup();
  engine.updateSettings({ paused: true });
  const [a, b, c] = [await engine.addIdea('Same'), await engine.addIdea('Same'), await engine.addIdea('বাংলা আইডিয়া')];
  assert.deepEqual([a.id, b.id, c.id], ['same', 'same-2', 'idea-3']);
  assert.equal(slugify('../../etc/passwd', 'x'), 'etc-passwd');
});
});
