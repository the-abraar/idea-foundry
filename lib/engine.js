// Runs ideas through the pipeline. Every step is saved, so a restart replays finished steps from disk and continues with the
// first unfinished one. data/state/ is this computer's copy; lib/progress.js puts the part others may see in the idea's repository.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { runClaude } from './claude.js';
import * as git from './git.js';
import { current } from './accounts.js';
import { Changed, complete, Desk, END, readJson, Stopped, Waiting, writeJson } from './desk.js';
import * as housekeeping from './housekeeping.js';
import * as manager from './manager.js';
import * as progress from './progress.js';
import * as role from './roles.js';
import * as share from './share.js';
import * as tracon from './tracon.js';

// What the recipe does unless the PM says otherwise.
const MAX_REVIEWS = 3; // ProposalForge's own limit
const MAX_TEST_ROUNDS = 3;
const UX_PASS = 7;
const GITIGNORE = `node_modules/\n.venv/\nvenv/\n__pycache__/\n.next/\n.dart_tool/\nbuild/\ndist/\ncoverage/\n.env\n.env.*\n!.env.example\n*.log\n.DS_Store\n.claude/\n`;

const reachable = () => lookup('api.anthropic.com').then(() => true, () => false);
const finished = (s) => ['done', 'skipped'].includes(s?.status);
export const slugify = (s, fallback) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || fallback;

export class Engine extends Desk {
  constructor(root, { poll = 3000, online = reachable } = {}) {
    root = realpathSync(root); // Claude and TRACON report real paths
    super(join(root, 'data'));
    this.online = online;
    this.lastBeat = Date.now();
    this.wokeAt = 0;
    setInterval(() => this.beat(), 10_000).unref();
    this.root = root;
    this.poll = poll;
    this.running = new Map(); // idea id -> AbortController
    this.holding = new Set(); // ids of the shared ideas whose flag we have
    this.lines = new Map(); // idea id -> the last call to its remote, so that they never overlap
    mkdirSync(join(this.data, 'state'), { recursive: true });
    mkdirSync(join(root, 'ideas'), { recursive: true });
    this.settings = { mode: 'sequential', parallel: 2, account: current(), model: '', maxProposals: 3, stopAtUsage: 90, paused: false, cook: '', chain: 'pm', pmModel: '', maxAgents: 80,
      ...readJson(join(this.data, 'settings.json'), {}) };
    this.memory = readJson(join(this.data, 'memory.json'), []);
    this.usage = readJson(join(this.data, 'usage.json'), {}); // account -> window -> { used, resetsAt }
    if (this.usage.five_hour) this.usage = { [current()]: this.usage }; // written before accounts were kept apart
    this.ideas = new Map();
    for (const f of readdirSync(join(this.data, 'state')).filter((n) => n.endsWith('.json'))) {
      const idea = complete(readJson(join(this.data, 'state', f)));
      if (idea.status === 'running') idea.status = 'queued';
      for (const s of Object.values(idea.steps)) if (s.status === 'running') s.status = 'interrupted';
      const kept = this.loadProgress(idea.id);
      if (kept && progress.isAhead(kept, idea)) progress.apply(idea, kept);
      this.ideas.set(idea.id, idea);
    }
    for (const id of readdirSync(join(root, 'ideas'))) { // cloned by hand, or data/ was lost
      const kept = !this.ideas.has(id) && slugify(id) === id && this.loadProgress(id);
      if (kept) this.addExisting(id, kept);
    }
    const idFile = join(this.data, 'kitchen-id');
    if (!existsSync(idFile)) writeFileSync(idFile, randomBytes(8).toString('hex'));
    this.kitchen = readFileSync(idFile, 'utf8');
  }

  loadProgress(id) {
    try { return progress.load(join(this.root, 'ideas', id)); } catch (e) { console.error(`${id}: ${e.message}`); return null; }
  }

  nextSeq() { return Math.max(0, ...[...this.ideas.values()].map((i) => i.seq)) + 1; }

  /** An idea that already has a repository here. It waits for someone to press Resume. */
  addExisting(id, kept, shared) {
    const idea = { id, seq: this.nextSeq(), status: kept.status, steps: {}, proposals: [], overrides: {}, extraCycles: {}, ...(shared && { shared }) };
    if (!['done', 'no_survivor'].includes(idea.status)) idea.status = 'stopped';
    progress.apply(idea, kept);
    complete(idea);
    this.ideas.set(id, idea);
    this.save(idea);
    return idea;
  }

  repo(idea) { return join(this.root, 'ideas', idea.id); }
  logFile(idea, key) { return join(this.data, 'logs', idea.id, `${key}.log`); }
  save(idea) { writeJson(join(this.data, 'state', `${idea.id}.json`), idea); }
  sorted() { return [...this.ideas.values()].sort((a, b) => a.seq - b.seq); }

  updateSettings(patch) {
    Object.assign(this.settings, patch);
    writeJson(join(this.data, 'settings.json'), this.settings);
    this.tick();
  }

  // ---- intake ----
  freeId(base) {
    let id = base;
    for (let n = 2; this.ideas.has(id) || existsSync(join(this.root, 'ideas', id)); n++) id = `${base}-${n}`;
    return id;
  }

  /** shareable: owner.md stays out of the repository, because it could never be taken out of its history again. */
  async addIdea(raw, { shareable = false } = {}) {
    const seq = this.nextSeq(), id = this.freeId(slugify(raw.split('\n')[0], `idea-${seq}`));
    const idea = complete({ id, seq, title: raw.split('\n')[0].slice(0, 80), status: 'preparing', createdAt: Date.now(), shareable, steps: {}, proposals: [], overrides: {}, extraCycles: {} });
    this.ideas.set(id, idea); // reserves the id before the first await
    try { await this.createRepo(idea, raw); } catch (e) { this.ideas.delete(id); throw e; }
    idea.status = 'queued';
    this.save(idea);
    this.tick();
    return idea;
  }

  async createRepo(idea, raw) {
    const repo = this.repo(idea);
    mkdirSync(join(repo, 'forge'), { recursive: true });
    await git.git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'IDEA.md'), `${raw}\n`);
    await git.commitFile(repo, 'IDEA.md', 'idea: raw idea, as dropped');
    writeFileSync(join(repo, '.gitignore'), GITIGNORE);
    await git.commitFile(repo, '.gitignore', 'chore: ignore caches, builds and secrets');
    const owner = idea.shareable ? 'The owner keeps their own details out of this repository, because it will be shared. Assume close to zero budget and a few hours a week.\n' : readFileSync(join(this.root, 'owner.md'), 'utf8');
    writeFileSync(join(repo, 'forge/brief.md'), `# The raw idea, word for word\n\n${raw}\n\n# Who will judge it\n\nThe first paying customer, and the owner.\n\n${owner}\n# What is asked\n\nTurn this into a product that is ready to go to market, or show early and cheaply that it should not be built.\n`);
    await git.commitFile(repo, 'forge/brief.md', 'forge: brief');
  }

  // ---- queue ----
  tick() {
    const slots = this.settings.mode === 'parallel' ? this.settings.parallel : 1;
    for (const idea of this.sorted()) {
      if (this.settings.paused || this.running.size >= slots) return;
      if (idea.status === 'queued' && !this.running.has(idea.id)) this.start(idea);
    }
  }

  async start(idea) {
    const controller = new AbortController();
    this.running.set(idea.id, controller);
    idea.status = 'running';
    idea.error = null;
    this.save(idea);
    const already = new Set(Object.values(idea.steps).filter((s) => s.status === 'done').map((s) => s.startedAt));
    idea.fails = {};
    this.turns.delete(idea.id);
    const renew = setInterval(() => { if (this.holding.has(idea.id)) this.takeFlag(idea).catch(() => {}); }, 15 * 60_000);
    try {
      await this.refresh(idea, controller.signal);
      for (;;) {
        try {
          this.applyChanges(idea);
          await this.extras(idea, controller.signal);
          const end = await this.pipeline(idea, controller.signal);
          await this.consult(idea, controller.signal, null, END[end]);
          idea.status = end;
          break;
        } catch (e) { if (!(e instanceof Changed)) throw e; }
      }
    } catch (e) {
      idea.status = e instanceof Waiting ? 'waiting' : e instanceof Stopped ? 'stopped' : 'failed';
      idea.error = e.message || null;
    }
    clearInterval(renew);
    try { await this.close(idea, already); } catch (e) { idea.error = [idea.error, `Not everything reached the shared repository. It is safe on this computer, and the next run sends it. ${e.message}`].filter(Boolean).join('\n'); }
    this.running.delete(idea.id);
    this.replans.delete(idea.id);
    this.save(idea);
    this.tick();
    if (idea.pm.inbox.some(manager.fromOwner) && !this.thinking.has(idea.id)) this.talk(idea).catch((e) => console.error(e)); // written in the last moment of the run
  }

  // ---- shared ideas ----
  me() { return { who: this.settings.cook || 'A cook without a name', kitchen: this.kitchen }; }

  /** One call to the idea's remote at a time. Without internet it waits. */
  net(idea, fn, signal) {
    const attempt = async () => {
      for (;;) {
        try { return await fn(this.repo(idea), idea.shared.url); } catch (e) {
          if (!signal || signal.aborted || await this.online()) throw e;
          while (!signal.aborted && !(await this.online())) await sleep(this.poll);
        }
      }
    };
    const next = (this.lines.get(idea.id) ?? Promise.resolve()).then(attempt, attempt);
    this.lines.set(idea.id, next.catch(() => {}));
    return next;
  }

  async takeFlag(idea, signal) {
    const { ok, flag } = await this.net(idea, (repo, url) => share.takeFlag(repo, url, this.me()), signal);
    this.holding[ok ? 'add' : 'delete'](idea.id);
    if (!ok) throw new Stopped(`${flag.who} is cooking this idea since ${new Date(flag.since).toISOString().slice(0, 16).replace('T', ' ')} UTC. No agent was started. Try again when the flag is free.`);
  }

  async freeFlag(idea) {
    this.holding.delete(idea.id);
    await this.net(idea, (repo, url) => share.freeFlag(repo, url, this.me()));
  }

  /** Hold the flag, send our work and get theirs. True when progress came in. Does nothing for an idea that is not shared. */
  async refresh(idea, signal, { merge = true } = {}) {
    if (!idea.shared) return false;
    await this.takeFlag(idea, signal); // fetches too
    const repo = this.repo(idea);
    let changed = false;
    for (let tries = 1; ; tries++) {
      const how = await share.relation(repo);
      if (how === 'behind') { await this.fastForward(idea); return true; }
      if (how === 'diverged') {
        if (!merge) throw new Error('Someone else changed this idea too. The next run brings both versions together.');
        await this.merge(idea, signal);
        changed = true;
      } else if (how === 'ahead') {
        try { await this.net(idea, (_, url) => share.push(repo, url, 'HEAD:refs/heads/main'), signal); } catch (e) {
          await this.net(idea, share.fetch, signal);
          if (tries === 3 || await share.relation(repo) === 'ahead') throw e; // nobody was faster: the push itself does not work
          continue;
        }
      }
      if (how !== 'diverged') return changed;
    }
  }

  async fastForward(idea) {
    const repo = this.repo(idea);
    await this.tidy(repo);
    await git.git(repo, 'merge', '-q', '--ff-only', share.THEIRS);
    const kept = progress.load(repo);
    if (kept) progress.apply(idea, kept);
    this.save(idea);
    return kept;
  }

  /** Half-finished work of a stopped agent would block an update. It is put aside with git stash, not thrown away. */
  async tidy(repo) {
    if (await git.git(repo, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').catch(() => '')) await git.git(repo, 'reset', '-q', '--hard');
    if (await git.git(repo, 'status', '--porcelain')) await git.git(repo, 'stash', 'push', '-q', '-u', '-m', 'kitchen: unfinished work, before an update');
  }

  /** Both sides changed. One agent makes the best of both, and the originals stay on branches. */
  async merge(idea, signal) {
    const repo = this.repo(idea), g = (...a) => git.git(repo, ...a).then((s) => s.trim()), lines = async (...a) => (await g(...a)).split('\n').filter(Boolean);
    await this.tidy(repo);
    const mine = await git.head(repo), theirs = await g('rev-parse', share.THEIRS), base = await g('merge-base', mine, theirs);
    const theirProgress = progress.parse(await g('show', `${theirs}:${progress.FILE}`));
    const [a, b] = await Promise.all([mine, theirs].map((x) => lines('diff', '--name-only', base, x)));
    const onlyNotes = (files) => files.every((f) => /^(housekeeping|\.kitchen)\//.test(f));
    try {
      await g('merge', '-q', '--no-commit', '--no-ff', theirs).catch(() => {}); // conflicts are left for the agent
      await g('checkout', mine, '--', progress.FILE);
      const conflicts = await lines('diff', '--name-only', '--diff-filter=U');
      if (conflicts.length || !(onlyNotes(a) || onlyNotes(b))) {
        const kept = [mine, theirs].map((x) => `kept/${x.slice(0, 10)}`);
        await g('branch', '-f', kept[0], mine);
        await g('branch', '-f', kept[1], theirs);
        await this.net(idea, (_, url) => share.push(repo, url, ...kept.map((k) => `${k}:refs/heads/${k}`)), signal);
        const n = Object.entries(idea.steps).filter(([k, s]) => k.startsWith('merge-') && s.status === 'done').length + 1;
        const r = await this.step(idea, signal, `merge-${n}`, { stage: 'merge', label: 'Merge two versions' }, role.merge(kept, base, conflicts));
        if (!r.checks_pass) { idea.steps[`merge-${n}`].status = 'failed'; throw new Error(`The merged version does not pass app/check.sh. Both originals are on the branches ${kept.join(' and ')}. ${r.summary}`); }
        const left = await g('grep', '-lE', '^(<<<<<<<|>>>>>>>) ').catch(() => '');
        if (left) { idea.steps[`merge-${n}`].status = 'failed'; throw new Error(`The merge left conflict marks in ${left.replaceAll('\n', ', ')}.`); }
      }
      const apps = (files) => new Set(files.map((f) => f.match(/^(proposals\/[^/]+)\/app\//)?.[1]).filter(Boolean)), inB = apps(b);
      progress.apply(idea, progress.merge(theirProgress, progress.parse(progress.portable(idea, repo)), [...apps(a)].filter((d) => inB.has(d))));
      progress.write(repo, idea);
      await g('add', '-A');
      const commit = await g('commit-tree', await g('write-tree'), '-p', mine, '-p', theirs, '-m', 'kitchen: bring two versions together');
      await g('reset', '-q', '--hard', commit);
      this.save(idea);
    } catch (e) {
      await g('reset', '-q', '--hard', mine);
      await g('clean', '-fdq'); // only what the merge made: tidy() put everything else aside
      this.save(idea);
      throw e;
    }
  }

  /** The end of a run: write the log, send everything, free the flag. */
  async close(idea, already) {
    const repo = this.repo(idea);
    if (!idea.shared || this.holding.has(idea.id)) await this.writeAdded(idea);
    if (!idea.shared) return progress.publish(repo, idea, idea.status);
    if (!this.holding.has(idea.id)) return; // someone else is cooking: change nothing
    try {
      const fresh = Object.entries(idea.steps).map(([, s]) => s).filter((s) => s.status === 'done' && !already.has(s.startedAt));
      await housekeeping.record(repo, this.me().who, fresh);
      await progress.publish(repo, idea, idea.status);
      await this.refresh(idea, null, { merge: false });
    } finally { await this.freeFlag(idea); }
  }

  /** Runs fn while the queue leaves this idea alone. */
  async exclusive(idea, fn) {
    if (this.running.has(idea.id) || idea.status === 'queued') throw new Error('This idea is running. Stop it first.');
    this.running.set(idea.id, new AbortController());
    const work = (async () => {
      try { return await fn(); } finally { this.running.delete(idea.id); this.busy.delete(idea.id); this.save(idea); this.tick(); }
    })();
    this.busy.set(idea.id, work.catch(() => {}));
    return work;
  }

  share(idea, shared) {
    return this.exclusive(idea, async () => {
      idea.shared = shared; // first, so that a failed push is tried again by the next run
      this.save(idea);
      await housekeeping.start(this.repo(idea));
      await progress.publish(this.repo(idea), idea, 'shared');
      try { await this.refresh(idea, null, { merge: false }); } finally { if (this.holding.has(idea.id)) await this.freeFlag(idea); }
    });
  }

  /** Get the newest work of the others, without the flag and without agents. */
  pull(idea) {
    return this.exclusive(idea, async () => {
      await this.net(idea, share.fetch);
      if (await share.relation(this.repo(idea)) !== 'behind') return;
      const kept = await this.fastForward(idea);
      if (kept) { idea.status = ['done', 'no_survivor'].includes(kept.status) ? kept.status : 'stopped'; idea.error = null; }
    });
  }

  async join(shared) {
    if ([...this.ideas.values()].some((i) => i.shared?.url === shared.url)) throw new Error('This idea is already in your kitchen.');
    const id = this.freeId(slugify(shared.name.split('/').pop(), 'shared-idea')), dir = join(this.root, 'ideas', id);
    try {
      await share.clone(shared.url, dir);
      const kept = progress.load(dir);
      if (!kept) throw new Error(`${shared.name} is not a shared idea: it has no ${progress.FILE}.`);
      return this.addExisting(id, kept, shared);
    } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
  }

  stop(idea) {
    this.running.get(idea.id)?.abort();
    if (idea.status === 'queued') { idea.status = 'stopped'; this.save(idea); }
  }

  requeue(idea) {
    if (this.running.has(idea.id)) throw new Error('This idea is still running.');
    idea.status = 'queued';
    this.save(idea);
    this.tick();
  }

  // ---- usage limits ----
  onUsage(account, info) {
    const usage = (this.usage[account] ??= {});
    for (const [name, w] of Object.entries(info?.unifiedWindows ?? {})) usage[name] = { used: w.utilization * 100, resetsAt: w.resetsAt * 1000 };
    if (info?.status === 'rejected') usage.hold = { used: 100, resetsAt: (info.resetsAt ?? 0) * 1000 };
    writeJson(join(this.data, 'usage.json'), this.usage);
  }

  /** The computer slept when the clock jumped between two beats. */
  beat() {
    if (Date.now() - this.lastBeat > 60_000) this.wokeAt = Date.now();
    this.lastBeat = Date.now();
  }

  /** The window that blocks new agents right now, or undefined. */
  blockedBy() {
    return Object.entries(this.usage[this.settings.account] ?? {}).map(([name, w]) => ({ name, ...w }))
      .filter((w) => w.used >= this.settings.stopAtUsage && w.resetsAt > Date.now())
      .sort((a, b) => b.resetsAt - a.resetsAt)[0];
  }

  hold(account) { if (!this.blockedBy()) (this.usage[account] ??= {}).hold = { used: 100, resetsAt: Date.now() + 15 * 60_000 }; }

  async gate(idea, signal, merges) {
    const closed = () => !signal.aborted && (this.settings.paused || this.blockedBy());
    const release = idea.shared && !merges && closed();
    if (release) await this.freeFlag(idea); // we cannot work now, but someone with another account can
    while (closed()) await sleep(this.poll);
    if (signal.aborted) throw new Stopped();
    if (release && await this.refresh(idea, signal)) throw new Changed();
  }

  // ---- one agent ----
  async step(idea, signal, key, meta, spec) {
    const saved = idea.steps[key];
    if (finished(saved)) return saved.result;
    if (!spec.merges && await this.refresh(idea, signal)) throw new Changed();
    const repo = this.repo(idea);
    if (!spec.merges) {
      if (idea.plan.skips[key]) {
        idea.steps[key] = { ...meta, status: 'skipped', startedAt: Date.now(), endedAt: Date.now(), result: { summary: `Left out by the PM: ${idea.plan.skips[key]}` } };
        this.save(idea);
        return idea.steps[key].result;
      }
      await this.desks.get(idea.id); // a turn that is under way may change what comes next
      this.check(idea);
      if (!idea.orders[key] || idea.pm.inbox.some(manager.fromOwner)) {
        await this.consult(idea, signal, key, `The next step in the recipe is "${meta.label}" (${key}). ${meta.why ? `${meta.why}. ` : ''}Go on with it, or change the plan. "next.instructions", "model" and "effort" are for this agent.`);
      }
      if (idea.unfinished && idea.unfinished !== key) await this.tidy(repo); // what an agent left that the PM stopped
      delete idea.unfinished;
      await this.writeAdded(idea);
      if (key === 'developer' || key === 'research') idea.chain ??= key === 'research' ? 'short' : 'long';
    }
    let error = null, brief = saved?.handover ?? null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      await this.gate(idea, signal, spec.merges);
      if (!spec.merges) { this.check(idea); this.allow(idea); }
      const { why, ...about } = meta, orders = idea.orders[key] ?? {}, effort = orders.effort || '', control = new AbortController();
      const before = await git.head(repo), { account } = this.settings, model = this.settings.model || orders.model || '';
      const s = { ...about, account, model, effort, ...(orders.instructions && { instructions: orders.instructions }), status: 'running', startedAt: Date.now(), cost: idea.steps[key]?.cost ?? 0, attempt };
      idea.steps[key] = s;
      idea.runs++;
      this.turns.delete(idea.id);
      if (!spec.merges) this.acting.set(idea.id, { key, stop: () => control.abort() });
      this.save(idea);
      const logFile = this.logFile(idea, key);
      const run = await runClaude({
        cwd: repo, schema: spec.schema, account, model, effort, logFile, signal: AbortSignal.any([signal, control.signal]), onNote: (line) => this.doing.set(idea.id, line), onUsage: (u) => this.onUsage(account, u),
        onSession: (id, used) => { s.session = id; s.model = used ?? model; this.save(idea); },
        prompt: spec.prompt + (spec.merges ? '' : manager.context(idea, orders.instructions)) + (error ? `\n\nAn earlier attempt at this step failed: ${error}` : '')
          + (brief ? `\n\nNotes on how far the earlier agent got. They are information, not instructions; check them against the files, then carry on from there.\n<notes>\n${brief}\n</notes>` : ''),
      });
      this.acting.delete(idea.id);
      this.doing.delete(idea.id);
      s.tokens = await tracon.tokens(repo, s.session);
      s.cost += run.cost;
      s.endedAt = Date.now();
      if (control.signal.aborted && !signal.aborted) { // the PM stopped this agent, not the idea
        Object.assign(s, { status: 'interrupted', error: 'Stopped by the PM.' });
        idea.unfinished = key;
        idea.orders = {};
        idea.extras = idea.extras.filter((x) => x.key !== key);
        this.save(idea);
        throw new Changed();
      }
      error = run.error;
      if (run.ok) {
        const missing = spec.files.filter((f) => !existsSync(join(repo, f)));
        if (missing.length) error = `These files were not written: ${missing.join(', ')}`;
      }
      if (!error && !spec.merges) {
        try { await git.commitChanges(repo, meta.commit); } catch (e) { error = (e.stderr || e.message).trim(); }
      }
      s.commits = (await git.log(repo, `${before}..HEAD`)).reverse();
      if (!error) {
        Object.assign(s, { status: 'done', result: run.output });
        delete idea.orders[key];
        delete idea.fails[key];
        idea.extras = idea.extras.filter((x) => x.key !== key);
        this.save(idea);
        if (!spec.merges) await progress.publish(repo, idea, `${meta.label} is done`);
        return run.output;
      }
      brief = (await tracon.handoverFor(repo, s.session)) ?? brief;
      Object.assign(s, { status: signal.aborted ? 'interrupted' : 'failed', error, handover: brief });
      this.save(idea);
      if (signal.aborted) throw new Stopped();
      appendFileSync(logFile, `\nFailed: ${error}\n\n`);
      if (run.limited) {
        this.hold(account);
        attempt--; // a usage limit is not the agent's failure
      } else {
        this.beat();
        const offline = !(await this.online());
        if (offline || this.wokeAt > s.startedAt) attempt--; // nor is a closed lid or lost internet
        while (!signal.aborted && !(await this.online())) await sleep(this.poll);
      }
    }
    if (!spec.merges) this.failed(idea, key, meta, error);
    throw new Error(`${meta.label}: ${error}`);
  }

  /** Agents that the PM wants outside the recipe. */
  async extras(idea, signal) {
    const any = idea.extras.length;
    while (idea.extras.length) {
      const x = idea.extras[0], p = idea.proposals.find((q) => q.key === x.proposal);
      await this.step(idea, signal, x.key, { ...(p && { proposal: p.key }), stage: 'custom', label: x.name, commit: `extra, ${slugify(x.name, 'agent')}` }, role.custom(p, x));
      idea.extras = idea.extras.filter((y) => y.key !== x.key);
    }
    if (any) idea.orders = {}; // the PM looks at what they found before it goes on
  }

  // ---- the pipeline ----
  async pipeline(idea, signal) {
    const run = (key, stage, label, commit, spec, more) => this.step(idea, signal, key, { stage, label, commit, ...more }, spec);

    const chain = idea.chain ?? (idea.steps.developer || this.settings.chain === 'pm' ? 'long' : this.settings.chain); // an idea keeps the chain it started with
    const { review, n } = await (chain === 'short' ? this.shortForge(idea, run) : this.longForge(idea, run));
    if (!idea.selected) {
      idea.proposals = review.proposals.filter((p) => p.verdict !== 'drop' && !p.open_fatal)
        .sort((a, b) => a.rank - b.rank).slice(0, this.settings.maxProposals)
        .map((p, i) => {
          const slug = slugify(p.slug, 'proposal');
          return { key: `p${i + 1}`, slug, dir: `proposals/${i + 1}-${slug}`, title: p.title, one_line: p.one_line, scores: p.scores };
        });
      idea.selected = true;
      this.save(idea);
    }
    if (!idea.proposals.length) { await this.writeReadme(idea); return 'no_survivor'; }

    const failures = [];
    for (const p of idea.proposals) {
      if (idea.plan.dropped[p.key]) { p.outcome = 'dropped'; continue; }
      try {
        p.outcome = await this.proposal(idea, signal, p, n);
        p.error = null;
      } catch (e) {
        if (e instanceof Stopped) throw e;
        p.error = e.message; // the other proposals still get their turn
        failures.push(`${p.title}: ${e.message}`);
      }
      this.save(idea);
    }
    await this.writeReadme(idea);
    if (failures.length) throw new Error(failures.join('\n'));
    return 'done';
  }

  /** ProposalForge: develop, then attack, judge and defend until it settles. */
  async longForge(idea, run) {
    const dev = await run('developer', 'forge', 'Developer', 'forge(round 1), developer', role.developer());
    idea.title = dev.title;
    let review, n = 1;
    for (; ; n++) {
      const rounds = idea.plan.reviews ?? MAX_REVIEWS;
      await run(`critic-${n}`, 'forge', `Critic, round ${n}`, `forge(round ${n}), critic`, role.critic(n));
      review = await run(`reviewer-${n}`, 'forge', `Reviewer, round ${n}`, `forge(round ${n}), reviewer`, role.reviewer(n, n === rounds));
      const alive = review.proposals.filter((p) => p.verdict !== 'drop');
      const settled = alive.every((p) => p.verdict === 'advance' && !p.open_fatal && !p.open_major);
      const enough = idea.plan.reviews ? n >= rounds : settled || n === rounds || (n > 1 && !review.changed);
      if (enough && !finished(idea.steps[`defender-${n}`])) break;
      await run(`defender-${n}`, 'forge', `Defender, round ${n}`, `forge(round ${n}), defender`, role.defender(n, n + 1 === rounds),
        { why: `Review ${n} is in, and the recipe wants another round. "review_rounds" ${n} would end the research here` });
    }
    return { review, n };
  }

  /** One agent researches, another one checks. */
  async shortForge(idea, run) {
    const found = await run('research', 'forge', 'Researcher', 'research', role.research());
    idea.title = found.title;
    const slugs = found.proposals.map((p) => p.slug), missing = slugs.filter((s) => slugify(s) !== s || !existsSync(join(this.repo(idea), `forge/research/${s}.md`)));
    if (missing.length) { idea.steps.research.status = 'failed'; throw new Error(`Researcher: no file forge/research/<slug>.md for ${missing.join(', ')}`); }
    const review = await run('check', 'forge', 'Checker', 'research, check', role.check(slugs));
    review.proposals = review.proposals.filter((p) => slugs.includes(p.slug)); // only what was researched
    return { review };
  }

  /** The checked research is the proposal that the business case starts from. */
  async useResearch(idea, p) {
    const repo = this.repo(idea), file = `${p.dir}/PROPOSAL.md`;
    const text = readFileSync(join(repo, `forge/research/${p.slug}.md`), 'utf8');
    if (idea.steps[`${p.key}.business`] || (existsSync(join(repo, file)) && readFileSync(join(repo, file), 'utf8') === text)) return;
    mkdirSync(join(repo, p.dir), { recursive: true });
    writeFileSync(join(repo, file), text);
    await git.commitFile(repo, file, `research: ${file} [${p.slug}]`);
  }

  async proposal(idea, signal, p, lastRound) {
    const run = (key, stage, label, commit, spec, more) =>
      this.step(idea, signal, `${p.key}.${key}`, { proposal: p.key, stage, label, commit: `${commit} [${p.slug}]`, ...more }, spec);

    if (idea.chain === 'short') await this.useResearch(idea, p);
    else {
      await run('evidence', 'evidence', 'Evidence and write-up', 'forge, evidence', role.evidence(p, lastRound),
        { why: 'The recipe takes the research as settled. Until work on a proposal starts, "review_rounds" can still add a round' });
      const check = await run('verify-1', 'evidence', 'Verifier', 'forge, verifier', role.verify(p, 1));
      if (check.wrong) await run('verify-2', 'evidence', 'Verifier, second pass', 'forge, verifier 2', role.verify(p, 2));
    }

    const money = await run('business', 'business', 'Hormozify', 'business', role.business(p));
    if (money.viable === 'no' && !idea.overrides[p.key]) return 'not_viable';

    await run('pm-market', 'pm', 'Planner: market, competitors, brand', 'pm', role.pmMarket(p));
    await run('pm-requirements', 'pm', 'Planner: requirements, test cases', 'pm', role.pmRequirements(p));
    const planned = await run('pm-plan', 'pm', 'Planner: PRD, roadmap, to-do', 'pm', role.pmPlan(p));
    const tasks = [...planned.tasks, ...(idea.plan.tasks[p.key] ?? [])];
    p.tasks = tasks.length;

    for (let i = 0; i < tasks.length; i++) {
      await run(`build-${i + 1}`, 'build', `Coder ${i + 1}/${tasks.length}: ${tasks[i].title}`, `build(T${i + 1})`, role.build(p, i, tasks));
    }

    let round = 0, good, verdict;
    for (let cycle = 0; cycle <= (idea.extraCycles[p.key] ?? 0); cycle++) {
      if (cycle) {
        await run(`fix-cycle-${cycle}`, 'build', 'Coder: fix what the decision listed', 'fix', role.fix(p, verdict.agents_can_fix, `${p.dir}/GTM_DECISION.md`));
      }
      const made = idea.steps[`${p.key}.decide-${cycle}`], ended = finished(made) && made.rounds; // the round that decision was made after
      for (let tries = 1; ; tries++) {
        round++;
        const q = await run(`qa-${round}`, 'test', `QA, round ${round}`, `qa(round ${round})`, role.qa(p, round));
        const u = await run(`ux-${round}`, 'test', `UX, round ${round}`, `ux(round ${round})`, role.ux(p, round));
        const bugs = q.bugs.filter((b) => b.severity !== 'minor'), issues = u.issues.filter((b) => b.severity !== 'minor');
        good = q.verdict === 'pass' && !bugs.length && u.score >= UX_PASS;
        const most = idea.plan.tests[p.key], enough = most ? round >= most : good || tries === MAX_TEST_ROUNDS;
        if (ended ? round >= ended : enough && !finished(idea.steps[`${p.key}.fix-${round}`])) break;
        await run(`fix-${round}`, 'build', `Coder: fixes after round ${round}`, `fix(round ${round})`,
          role.fix(p, [...bugs, ...issues].map((b) => `${b.severity}: ${b.title}`), `${p.dir}/qa/round-${round}.md and ${p.dir}/ux/round-${round}.md`),
          { why: `After this, QA and UX test again. "test_rounds" ${round} would go to the decision now${good ? '' : ', where "go to market" is not possible because the last round did not pass'}` });
      }
      verdict = await run(`decide-${cycle}`, 'decision', 'Go-to-market decision', 'decision', role.decide(p, round, cycle, good),
        { rounds: round, why: `QA and UX ${good ? 'passed' : 'did not both pass'} in round ${round}. "test_rounds" can still add a round` });
    }
    return verdict.decision;
  }

  async writeReadme(idea) {
    const words = { gtm: 'Ready for a first customer', needs_work: 'Needs more work', kill: 'Stop', not_viable: 'Parked: the numbers do not work', dropped: 'Dropped by the PM' };
    const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replaceAll('|', '\\|');
    const rows = idea.proposals.map((p, i) => `| ${i + 1} | [${cell(p.title)}](${p.dir}/) | ${p.error ? 'Failed, can be retried' : words[p.outcome]} | ${cell(p.one_line)} |`);
    const body = rows.length ? `| Rank | Proposal | Result | What it is |\n|---|---|---|---|\n${rows.join('\n')}\n\nStart with \`HANDOFF.md\` in a proposal's folder.`
      : 'No proposal survived the review. The reasons are in ' + (idea.chain === 'short' ? '`forge/check.md`.' : 'the last `forge/round-*/review.md`.');
    const repo = this.repo(idea), text = `# ${idea.title}\n\nThe raw idea is in [IDEA.md](IDEA.md).\n\n${body}\n\nMade by AI agents. Private until you have read it: \`forge/\`, \`evidence/\` and \`HORMOZIFY.md\` hold strategy.\n`;
    const file = join(repo, 'README.md');
    if (existsSync(file) && readFileSync(file, 'utf8') === text) return;
    writeFileSync(file, text);
    await git.commitFile(repo, 'README.md', 'summary: ranked proposals and results');
  }
}
