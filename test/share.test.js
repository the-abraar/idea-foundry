// One bare repository stands in for GitHub, and two engines on this computer are the two kitchens.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

process.env.TRACON_URL = 'http://127.0.0.1:9';
process.env.CLAUDE_BIN = join(import.meta.dirname, 'fake-claude.js');
const { Engine } = await import('../lib/engine.js');
const share = await import('../lib/share.js');
const progress = await import('../lib/progress.js');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function hub() {
  const root = mkdtempSync(join(tmpdir(), 'kitchen-hub-')), url = join(root, 'idea.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', url);
  return { url, name: 'someone/idea', has: (branch) => git(url, 'branch', '--list', branch) !== '', show: (f) => git(url, 'show', f) };
}
function kitchen(cook) {
  const root = mkdtempSync(join(tmpdir(), 'kitchen-')), calls = () => (existsSync(join(root, 'calls.jsonl')) ? readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) : []);
  writeFileSync(join(root, 'owner.md'), 'SECRET BUDGET\n');
  const engine = new Engine(root, { poll: 20, online: async () => true });
  engine.updateSettings({ cook, maxProposals: 2 });
  return { root, engine, calls };
}
async function until(what, ok) {
  for (let i = 0; i < 1500; i++) { if (ok()) return; await sleep(20); }
  throw new Error(`timed out: ${what}`);
}
const settled = (engine, idea) => until(`${idea.status} ${idea.error}`, () => !['queued', 'running'].includes(idea.status) && !engine.running.size);
const finished = (idea) => Object.keys(idea.steps).filter((k) => idea.steps[k].status === 'done');

/** A's idea, stopped once `step` is done, and shared. */
async function halfway(a, repo, step, words = 'An idea') {
  const idea = await a.engine.addIdea(words, { shareable: true });
  await until(step, () => idea.steps[step]?.status === 'done');
  a.engine.stop(idea);
  await settled(a.engine, idea);
  await a.engine.share(idea, repo);
  return idea;
}
function commit(repo, file, text) {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', `change ${file}`);
}

describe('a shared idea', { concurrency: true }, () => {
test('another kitchen goes on from the last finished step, and the first one gets the result', async () => {
  const repo = hub(), a = kitchen('Ada'), b = kitchen('Bo');
  const idea = await halfway(a, repo, 'p1.evidence'), before = finished(idea);
  const copy = await b.engine.join(repo);
  assert.equal(copy.status, 'stopped', 'joining starts no agent');
  assert.deepEqual(finished(copy), before);
  assert.equal(b.calls().length, 0);
  b.engine.requeue(copy);
  await settled(b.engine, copy);
  assert.equal(copy.error, null);
  assert.equal(copy.status, 'done');
  assert.equal(b.calls().filter((c) => ['Developer', 'Critic', 'Reviewer'].includes(c.role)).length, 0, 'no finished step is repeated');
  assert.equal((await share.readFlag(b.engine.repo(copy))).cooking, false, 'the flag is free again');
  assert.match(repo.show('main:housekeeping/LOG.md'), /Bo: .*Hormozify/);
  assert.equal(git(b.engine.repo(copy), 'remote'), '', 'an agent finds no address to push to');

  await a.engine.pull(idea);
  assert.equal(idea.status, 'done');
  assert.deepEqual(finished(idea).sort(), finished(copy).sort());
  await assert.rejects(b.engine.join(repo), /already/);
});

test('nothing private is sent', async () => {
  const repo = hub(), a = kitchen('Ada');
  await halfway(a, repo, 'critic-1');
  const all = git(repo.url, 'log', '-p', '--all', '--format=%B');
  for (const secret of ['SECRET BUDGET', 'abcd1234-0000', '"account"', homedir(), a.root]) assert.ok(!all.includes(secret), secret);
});

test('of two kitchens that reach for the flag together, one gets it and the other starts no agent', async () => {
  const repo = hub(), a = kitchen('Ada'), b = kitchen('Bo');
  const idea = await halfway(a, repo, 'developer'), copy = await b.engine.join(repo);
  for (let i = 0; i < 5; i++) {
    const got = await Promise.allSettled([a.engine.takeFlag(idea), b.engine.takeFlag(copy)]);
    assert.deepEqual(got.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    const [winner, x] = got[0].status === 'fulfilled' ? [a, idea] : [b, copy];
    await winner.engine.freeFlag(x);
  }
  await a.engine.takeFlag(idea);
  const calls = b.calls().length;
  b.engine.requeue(copy);
  await settled(b.engine, copy);
  assert.equal(copy.status, 'stopped');
  assert.match(copy.error, /Ada is cooking this idea since 20/);
  assert.equal(b.calls().length, calls);
});

test('work that went two ways is merged by one agent, both originals stay, and mixed code is tested again', async () => {
  const repo = hub(), a = kitchen('Ada'), b = kitchen('Bo');
  a.engine.updateSettings({ maxProposals: 5 });
  const idea = await halfway(a, repo, 'p2.build-1'), copy = await b.engine.join(repo), [ra, rb] = [a.engine.repo(idea), b.engine.repo(copy)];
  commit(ra, 'proposals/2-second/app/x.txt', 'from Ada\n');
  commit(ra, 'only-ada.txt', 'a\n');
  commit(rb, 'proposals/2-second/app/x.txt', 'from Bo\n');
  b.engine.requeue(copy);
  await settled(b.engine, copy);
  assert.equal(copy.status, 'done');
  const old = [git(ra, 'rev-parse', 'HEAD'), git(repo.url, 'rev-parse', 'main')];
  assert.ok(copy.steps['p2.decide-0']);

  a.engine.requeue(idea);
  await settled(a.engine, idea);
  assert.equal(idea.error, null);
  assert.equal(idea.status, 'done');
  assert.equal(a.calls().filter((c) => c.role === 'Merger').length, 1);
  assert.equal(a.calls().filter((c) => c.role === 'QA').length, 2, 'the mix is tested again');
  assert.equal(a.calls().filter((c) => c.role === 'Coder').length, 2, 'the build is not repeated, only the fix');
  const x = repo.show('main:proposals/2-second/app/x.txt');
  assert.match(x, /from Ada/); assert.match(x, /from Bo/); assert.doesNotMatch(x, /<<<<|>>>>/);
  assert.equal(repo.show('main:only-ada.txt'), 'a');
  for (const commit of old) {
    assert.equal(git(repo.url, 'rev-parse', `kept/${commit.slice(0, 10)}`), commit);
    git(repo.url, 'merge-base', '--is-ancestor', commit, 'main'); // throws when history was lost
  }
});

test('a bad merge is refused, and our own version is left as it was', async () => {
  const repo = hub(), a = kitchen('Ada'), b = kitchen('Bo');
  const idea = await halfway(a, repo, 'developer', 'CLUMSY HOPELESS'), ra = a.engine.repo(idea), rb = b.engine.repo(await b.engine.join(repo));
  commit(ra, 'x.txt', 'Ada\n'); commit(rb, 'x.txt', 'Bo\n');
  git(rb, 'push', '-q', repo.url, 'HEAD:main');
  const mine = git(ra, 'rev-parse', 'HEAD'), theirs = git(rb, 'rev-parse', 'HEAD');
  a.engine.requeue(idea);
  await settled(a.engine, idea);
  assert.equal(idea.status, 'failed');
  assert.match(idea.error, /conflict marks in x.txt/);
  assert.equal(readFileSync(join(ra, 'x.txt'), 'utf8'), 'Ada\n');
  assert.equal(git(ra, 'status', '--porcelain'), '');
  git(ra, 'merge-base', '--is-ancestor', mine, 'HEAD');
  assert.equal(git(repo.url, 'rev-parse', 'main'), theirs, 'and theirs is untouched');
  assert.equal((await share.readFlag(ra)).cooking, false);
});

test('a note someone wrote on GitHub needs no agent', async () => {
  const repo = hub(), a = kitchen('Ada'), b = kitchen('Bo');
  const idea = await halfway(a, repo, 'developer', 'HOPELESS'), rb = b.engine.repo(await b.engine.join(repo));
  commit(rb, 'housekeeping/OWNER_WORKS.md', '# Only a person can do these\n\n- [x] done\n');
  git(rb, 'push', '-q', repo.url, 'HEAD:main');
  commit(a.engine.repo(idea), 'mine.txt', 'x\n');
  a.engine.requeue(idea);
  await settled(a.engine, idea);
  assert.equal(idea.status, 'no_survivor');
  assert.equal(a.calls().filter((c) => c.role === 'Merger').length, 0);
  assert.match(repo.show('main:housekeeping/OWNER_WORKS.md'), /\[x\] done/);
});

test('while an account waits for its usage window, the flag is free', async () => {
  const repo = hub(), a = kitchen('Ada'), idea = await halfway(a, repo, 'developer', 'HOPELESS');
  a.engine.updateSettings({ paused: false, account: '.claude-a' });
  a.engine.onUsage('.claude-a', { unifiedWindows: { five_hour: { utilization: 1, resetsAt: Date.now() / 1000 + 3600 } } });
  const log = () => git(repo.url, 'log', '--format=%s', 'flag').split('\n');
  const n = log().length;
  a.engine.requeue(idea);
  await until('taken and freed', () => log().length === n + 2 && /is done/.test(log()[0]));
  assert.equal(idea.status, 'running');
  a.engine.updateSettings({ account: '.claude-b' });
  await settled(a.engine, idea);
  assert.equal(idea.status, 'no_survivor');
});
});

// Not beside the others: it turns back the clock of the whole process.
test('a flag without a sign of life for two hours can be taken over', async (t) => {
  const repo = hub(), a = kitchen('Ada'), b = kitchen('Bo');
  const idea = await halfway(a, repo, 'developer', 'HOPELESS'), copy = await b.engine.join(repo);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() - share.STALE - 60_000 });
  await a.engine.takeFlag(idea);
  t.mock.timers.reset();
  await b.engine.takeFlag(copy);
  await assert.rejects(a.engine.takeFlag(idea), /Bo is cooking/);
});

test('progress from others cannot name paths outside the idea', () => {
  const ok = { steps: {}, proposals: [{ key: 'p1', slug: 'a', dir: 'proposals/1-a' }] };
  assert.equal(progress.parse(JSON.stringify(ok)).proposals.length, 1);
  for (const bad of [{ ...ok, steps: { '../../x': { status: 'done', result: {} } } }, { ...ok, proposals: [{ key: 'p1', slug: '../x', dir: 'proposals/1-../x' }] }, { ...ok, proposals: [{ key: '"onclick', slug: 'a', dir: 'a' }] }, { steps: 1 }]) {
    assert.throws(() => progress.parse(JSON.stringify(bad)));
  }
});

test('progress survives a lost data folder, and an idea from before .kitchen/ keeps working', async () => {
  const a = kitchen('Ada'), idea = await a.engine.addIdea('HOPELESS');
  await settled(a.engine, idea);
  const b = kitchen('Bo');
  execFileSync('cp', ['-R', a.engine.repo(idea), join(b.root, 'ideas/found')]);
  assert.equal(new Engine(b.root).ideas.get('found').status, 'no_survivor');
  execFileSync('rm', [join(a.engine.repo(idea), progress.FILE)]);
  assert.deepEqual(finished(new Engine(a.root).ideas.get('hopeless')), finished(idea));
});

test('names of GitHub repositories', () => {
  assert.equal(share.repoName('https://github.com/a-b/c.d.git'), 'a-b/c.d');
  assert.equal(share.repoName('a/b'), 'a/b');
  for (const bad of ['', 'a', '-a/b', 'a/..', '../b', 'ext::sh -c x', 'https://evil.example/a/b', 'a/b/c', 'git@github.com:a/b']) assert.equal(share.repoName(bad), null, bad);
});
