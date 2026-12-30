// Where the engine and the PM meet: asking it before every agent, carrying out what it orders, and passing on what the owner writes.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { change, touches } from './changes.js';
import { runClaude } from './claude.js';
import * as git from './git.js';
import * as manager from './manager.js';
import * as progress from './progress.js';

export class Stopped extends Error {}
export class Changed extends Stopped {} // someone else's work came in, or the PM changed the plan: replay the pipeline from it
export class Waiting extends Stopped {} // the owner has to answer first

const MAX_TURNS = 6;
const MORE_RUNS = 40;
export const END = {
  done: 'The recipe is finished: every proposal has its result. "continue" ends the run. If something is worth more work, order it with "changes". Give the owner a status they can act on.',
  no_survivor: 'No proposal survived the research. "continue" ends the run. If the research missed something, order more with "changes". Tell the owner why nothing survived.',
};
const when = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

export const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
export const writeJson = (file, value) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1));
  renameSync(`${file}.tmp`, file);
};

/** Fields that ideas from older versions do not have. */
export function complete(idea) {
  const fresh = { pm: manager.blank(), plan: manager.blankPlan(), orders: {}, extras: [], pending: [], fails: {}, epoch: 0, spent: 0, extraRuns: 0, runs: Object.keys(idea.steps).length };
  for (const [k, v] of Object.entries(fresh)) idea[k] ??= v;
  return idea;
}

export class Desk {
  constructor(data) {
    this.data = data;
    this.desks = new Map(); // idea id -> the PM's last turn, so that turns never overlap
    this.thinking = new Set(); // ids of the ideas whose PM is busy
    this.acting = new Map(); // idea id -> { key, stop } of the agent at work
    this.doing = new Map(); // idea id -> the last line of the agent at work
    this.busy = new Map(); // idea id -> short work on the repository without an agent, such as saving or sharing
    this.replans = new Set(); // ids whose PM wants to be asked again before anything else starts
    this.turns = new Map(); // idea id -> PM turns since the last agent, against going round in circles
    this.memory = []; // what the PM remembers for every idea
  }

  setMemory(memory) { writeJson(join(this.data, 'memory.json'), this.memory = memory); }

  // ---- before an agent ----
  /** Is the plan still the same, and may work go on? */
  check(idea) {
    if (this.replans.delete(idea.id)) { idea.orders = {}; throw new Changed(); }
    if (idea.pending.length) throw new Changed();
    if (manager.mustWait(idea)) throw new Waiting();
  }

  /** The PM decides how many agents run, so there is a point where the owner is asked. */
  allow(idea) {
    const most = this.settings.maxAgents + idea.extraRuns;
    if (idea.runs < most) return;
    idea.pm.questions.push(manager.entry('q', {
      app: 'runs', question: `This idea has used ${idea.runs} agent runs, and your limit is ${most}. Go on?`,
      why: 'The PM decides how many rounds there are. This limit, in the settings, keeps that from costing more than you want.',
      options: [`Yes, ${MORE_RUNS} more`, 'No, stop here'], meanwhile: 'No agent starts.', urgency: 'now', importance: 'vital', pause: true, state: 'open',
    }));
    this.save(idea);
    throw new Waiting();
  }

  /** Do what the PM ordered. It hears on its next turn what was not possible. */
  applyChanges(idea) {
    const list = idea.pending;
    idea.pending = [];
    for (const c of list) {
      try { manager.note(idea, 'pm', change(idea, c, this.settings)); } catch (e) {
        manager.note(idea, 'pm', `Not possible: ${c.do.replaceAll('_', ' ')}. ${e.message}`);
        idea.pm.inbox.push(manager.entry('e', { kind: 'refused', text: `Your change "${c.do}" was not made: ${e.message}` }));
      }
    }
    if (list.length) this.save(idea);
  }

  /** An agent failed twice. The PM may know another way, once. */
  failed(idea, key, meta, error) {
    delete idea.orders[key];
    idea.extras = idea.extras.filter((x) => x.key !== key);
    idea.fails[key] = (idea.fails[key] ?? 0) + 1;
    if (idea.fails[key] > 1) return;
    idea.pm.inbox.push(manager.entry('e', { kind: 'failed', text: `"${meta.label}" (${key}) failed twice: ${error} If you go on without a change it is tried again; if it fails again, the ${meta.proposal ? 'proposal' : 'idea'} is marked as failed.` }));
    this.save(idea);
    throw new Changed();
  }

  // ---- one turn of the PM ----
  facts(idea) {
    const { model, chain, maxProposals, maxAgents } = this.settings, w = this.usage[this.settings.account] ?? {};
    const cost = Object.values(idea.steps).reduce((a, s) => a + (s.cost ?? 0), idea.spent), { plan } = idea;
    const mine = Object.entries({ 'review rounds': plan.reviews, 'test rounds': plan.tests, 'added tasks': plan.tasks, 'left out': plan.skips, 'extra agents not started yet': idea.extras.map((x) => x.name) })
      .filter(([, v]) => (typeof v === 'number' ? v : v && Object.keys(v).length));
    return [`The idea is ${idea.status}${this.settings.paused ? ', and the owner has paused the whole kitchen' : ''}. Now: ${when(Date.now())} UTC.`,
      `Agent runs so far: ${idea.runs} of ${maxAgents + idea.extraRuns}. Cost so far: about $${cost.toFixed(2)} at API prices.`,
      `Usage window: ${['five_hour', 'seven_day'].filter((k) => w[k]?.resetsAt > Date.now()).map((k) => `${k.replace('_', ' ')} ${Math.round(w[k].used)}% used`).join(', ') || 'unknown'}.`,
      model ? `The owner has fixed the model for every agent: ${model}. Your choice of model has no effect.` : 'The model of each agent is your choice.',
      chain === 'pm' ? `The kind of research is ${idea.chain ? `set: ${idea.chain}` : 'your choice before the first agent. Without a choice it is long'}.` : `The owner has chosen the ${idea.chain ?? chain} research.`,
      `At most ${maxProposals} proposals are kept after the research. The recipe does at most 3 reviews and 3 test rounds, fewer when nothing major is open.`,
      ...mine.map(([k, v]) => `Your plan, ${k}: ${JSON.stringify(v)}`)];
  }

  /** Turns of one idea never overlap. `now` is asked when the turn starts, because things may have changed while it waited. */
  turn(idea, now, options) {
    const next = (this.desks.get(idea.id) ?? Promise.resolve()).then(() => this.oneTurn(idea, now(), options));
    this.desks.set(idea.id, next.catch(() => {}));
    return next;
  }

  async oneTurn(idea, now, { signal, talking = false }) {
    if (!now) return { nothing: true };
    const repo = this.repo(idea), seen = new Set(idea.pm.inbox), { account } = this.settings;
    this.thinking.add(idea.id);
    try {
      const run = await runClaude({
        cwd: repo, schema: manager.SCHEMA, account, model: this.settings.pmModel || this.settings.model, tools: 'Read,Glob,Grep', maxUsd: 3, timeout: 15 * 60_000,
        logFile: this.logFile(idea, 'manager'), signal, onUsage: (u) => this.onUsage(account, u), onSession: () => {},
        prompt: manager.prompt({ idea, raw: readFileSync(join(repo, 'IDEA.md'), 'utf8'), everywhere: this.memory, now, facts: this.facts(idea) }),
      });
      idea.pm.cost += run.cost;
      if (!run.ok) return { error: run.error, limited: run.limited, account };
      const out = run.output, memory = manager.take(idea, out, this.memory);
      if (JSON.stringify(memory) !== JSON.stringify(this.memory)) this.setMemory(memory);
      idea.pm.inbox = idea.pm.inbox.filter((e) => !seen.has(e));
      idea.pm.error = null;
      idea.pending.push(...out.changes);
      if (talking) this.interrupt(idea, out);
      return out.next;
    } finally {
      this.thinking.delete(idea.id);
      this.save(idea);
    }
  }

  /** Stop the agent at work when the PM wants that, or when its work would be thrown away. */
  interrupt(idea, { next, changes }) {
    const agent = this.acting.get(idea.id);
    if (!agent) { if (next.go === 'replan' && this.running.has(idea.id)) this.replans.add(idea.id); return; }
    if (next.go !== 'replan' && !changes.some((c) => touches(idea, c, agent.key))) return;
    const { label } = idea.steps[agent.key];
    idea.pm.inbox.push(manager.entry('e', { kind: 'stopped', text: `The agent on "${label}" (${agent.key}) was stopped, as you wanted. Say what comes next.` }));
    manager.note(idea, 'pm', `Stopped "${label}" to change the plan.`);
    agent.stop();
  }

  /** Ask the PM before the next agent (`key`), or at the end of the recipe. Returns when the plan stands; throws Changed when it does not. */
  async consult(idea, signal, key, now) {
    const n = (this.turns.get(idea.id) ?? 0) + 1;
    this.turns.set(idea.id, n);
    if (n > MAX_TURNS) throw new Error(`The PM changed the plan ${MAX_TURNS} times without starting an agent. Write to it, then resume.`);
    let next;
    for (let failed = 0; ;) {
      await this.gate(idea, signal);
      const began = Date.now();
      next = await this.turn(idea, () => now, { signal });
      if (signal.aborted) throw new Stopped();
      if (!next.error) break;
      if (next.limited) { this.hold(next.account); continue; }
      this.beat();
      if (await this.online() && this.wokeAt <= began && ++failed === 2) throw new Error(`PM: ${next.error}`);
      while (!signal.aborted && !(await this.online())) await sleep(this.poll);
    }
    if (next.go === 'stop') { idea.orders = {}; throw new Stopped('The PM stopped the work on this idea. Its reason is in Housekeeping.'); }
    idea.orders = key ? { [key]: { instructions: next.instructions, model: next.model, effort: next.effort } } : {};
    this.save(idea);
    this.check(idea);
  }

  // ---- the owner ----
  /** Everything the owner sends goes through here. The texts stay as they are: there is no way to edit one. */
  tell(idea, kind, text) {
    const { pm } = idea;
    if (kind !== 'button') pm.chat.push(manager.entry('c', { who: 'you', text: { message: text, addition: `Added to the idea: ${text}`, answer: `Answer: ${text}` }[kind] }));
    if (kind === 'addition') {
      pm.added.push(manager.entry('a', { text }));
      manager.note(idea, 'owner', `You added to the idea: ${text.split('\n')[0].slice(0, 160)}`);
    }
    pm.inbox.push(manager.entry('e', { kind, text }));
    pm.error = null;
    this.save(idea);
    if (kind !== 'button') this.talk(idea).catch((e) => console.error(e));
  }

  answer(idea, id, text) {
    const q = idea.pm.questions.find((x) => x.id === id && manager.isOpen(x));
    if (!q) throw new Error('This question is already settled.');
    Object.assign(q, { state: 'answered', answer: text, changedAt: Date.now() });
    if (q.app === 'runs' && text !== q.options[1]) idea.extraRuns += MORE_RUNS;
    manager.note(idea, 'owner', `You answered "${q.question}": ${text.slice(0, 200)}`);
    this.tell(idea, 'answer', `"${q.question}" ${text}`);
  }

  forget(idea, id) {
    this.setMemory(this.memory.filter((m) => m.id !== id));
    for (const m of idea.pm.memory) if (m.id === id) Object.assign(m, { forgotten: true, changedAt: Date.now() });
    this.save(idea);
  }

  situation(idea) {
    if (!idea.pm.inbox.some(manager.fromOwner)) return null; // the PM has seen it on another turn
    const agent = this.acting.get(idea.id), s = agent && idea.steps[agent.key];
    if (s) return `The agent "${s.label}" (${agent.key}) has been working for ${Math.round((Date.now() - s.startedAt) / 60000)} minutes. The last lines of its log:\n${this.tail(idea, agent.key)}\nIt goes on unless you replan or stop. "next.instructions", "model" and "effort" have no effect now.`;
    if (this.running.has(idea.id)) return 'The idea is running, between two agents. You will be asked again before the next one.';
    return `Nothing is running. The idea is ${idea.status}${idea.error ? `, with this error: ${idea.error}` : ''}. Changes are made now, and "continue" starts the work.`;
  }

  tail(idea, key) {
    const file = this.logFile(idea, key);
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').slice(-25).join('\n').slice(-4000) : '';
  }

  /** The PM answers at once, also while an agent works and when nothing runs. */
  async talk(idea) {
    let next;
    for (let tries = 1; tries <= 2; tries++) {
      next = await this.turn(idea, () => this.situation(idea), { signal: new AbortController().signal, talking: true }).catch((e) => ({ error: e.message }));
      if (!next.error || next.limited) break;
    }
    if (next.error) { idea.pm.error = next.limited ? 'The usage window of this account is full, so the PM cannot answer yet.' : next.error; this.save(idea); }
    const { go } = next;
    while (this.busy.has(idea.id)) await this.busy.get(idea.id); // it looks like a run, but nothing would start afterwards
    if (this.running.has(idea.id) || idea.status === 'queued') { if (go === 'stop') this.stop(idea); return; } // changes are made before the next agent
    const answered = idea.status === 'waiting' && !manager.mustWait(idea);
    if (next.nothing && !answered) return;
    this.applyChanges(idea);
    if (go === 'stop') { if (idea.status === 'waiting') idea.status = 'stopped'; this.save(idea); }
    else if (go === 'continue' || go === 'replan' || answered) return this.requeue(idea);
    if (!idea.shared) await this.exclusive(idea, async () => { await this.writeAdded(idea); await progress.publish(this.repo(idea), idea, 'notes of the PM'); });
  }

  /** Additions become files between two agents, never while one works on the repository. */
  async writeAdded(idea) {
    const repo = this.repo(idea);
    for (const [i, a] of idea.pm.added.entries()) {
      const file = `additions/${i + 1}.md`;
      if (a.file) continue;
      if (!existsSync(join(repo, file))) {
        mkdirSync(join(repo, 'additions'), { recursive: true });
        writeFileSync(join(repo, file), `${a.text}\n`);
        await git.commitFile(repo, file, `idea: added by the owner (${i + 1})`);
      }
      a.file = file;
    }
  }
}
