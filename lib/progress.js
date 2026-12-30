// An idea's progress, kept in its own repository so that another kitchen can go on from it. What belongs to this computer
// (session ids, account names, errors, home paths) stays in data/state/ and never gets in here.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { commitFile } from './git.js';
import * as manager from './manager.js';

export const FILE = '.kitchen/state.json';
const FIELDS = ['title', 'createdAt', 'chain', 'shareable', 'selected', 'proposals', 'overrides', 'extraCycles', 'plan', 'epoch', 'spent', 'runs'];
const OUTCOMES = ['gtm', 'needs_work', 'kill', 'not_viable', 'dropped'];
const FINISHED = ['done', 'skipped'];
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const done = (idea) => Object.values(idea.steps).filter((s) => FINISHED.includes(s.status)).length;

export function portable(idea, repo) {
  const out = { version: 1, status: ['done', 'no_survivor'].includes(idea.status) ? idea.status : 'stopped' };
  for (const f of FIELDS) out[f] = idea[f];
  out.proposals = idea.proposals.map(({ error, ...p }) => p);
  out.pm = manager.portable(idea.pm);
  out.steps = {};
  for (const [k, { session, account, handover, error, ...s }] of Object.entries(idea.steps)) if (FINISHED.includes(s.status)) out.steps[k] = s;
  return `${JSON.stringify(out, null, 1).replaceAll(repo, '.').replaceAll(homedir(), '~')}\n`;
}

/** Read what another kitchen may have written. Keys and folders become paths here, so they are checked. */
export function parse(text) {
  const s = JSON.parse(text);
  if (!isObject(s) || !isObject(s.steps) || !Array.isArray(s.proposals)) throw new Error(`${FILE} is not a progress file.`);
  const steps = {};
  for (const [k, v] of Object.entries(s.steps)) {
    if (!/^(p\d{1,2}\.)?[a-z][a-z0-9-]{0,60}$/.test(k) || !isObject(v)) throw new Error(`${FILE} has a bad step: ${k}`);
    if (FINISHED.includes(v.status) && isObject(v.result)) steps[k] = { ...v, label: String(v.label), commits: Array.isArray(v.commits) ? v.commits : [] };
  }
  for (const p of s.proposals) {
    if (!/^p\d{1,2}$/.test(p?.key) || !/^[a-z0-9-]+$/.test(p.slug) || p.dir !== `proposals/${p.key.slice(1)}-${p.slug}` || (p.outcome && !OUTCOMES.includes(p.outcome))) throw new Error(`${FILE} has a bad proposal.`);
  }
  return { ...s, title: String(s.title ?? 'Untitled'), steps, overrides: isObject(s.overrides) ? s.overrides : {}, extraCycles: isObject(s.extraCycles) ? s.extraCycles : {},
    pm: manager.clean(s.pm), plan: manager.cleanPlan(s.plan), epoch: Number(s.epoch) || 0, spent: Number(s.spent) || 0, runs: Number(s.runs) || 0 };
}

export const load = (repo) => (existsSync(join(repo, FILE)) ? parse(readFileSync(join(repo, FILE), 'utf8')) : null);

/** Take over progress from the repository. Notes of this computer on the same run of a step are kept. */
export function apply(idea, from) {
  const steps = {};
  for (const [k, s] of Object.entries(from.steps)) steps[k] = idea.steps[k]?.startedAt === s.startedAt ? { ...idea.steps[k], ...s } : s;
  for (const [k, s] of Object.entries(idea.steps)) if (!steps[k] && !FINISHED.includes(s.status)) steps[k] = s;
  for (const f of FIELDS) if (from[f] !== undefined) idea[f] = from[f];
  idea.pm = idea.pm ? manager.combine(idea.pm, from.pm) : from.pm;
  idea.steps = steps;
}

/** Doing a step again takes finished steps away, so the number of such restarts (epoch) counts first. */
const ahead = (a, b, count = done) => (a.epoch - b.epoch || count(a) - count(b)) > 0;
export const isAhead = (from, idea) => ahead(from, idea);

export function write(repo, idea) {
  const file = join(repo, FILE), text = portable(idea, repo);
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return true;
}

export async function publish(repo, idea, what) {
  if (write(repo, idea)) await commitFile(repo, FILE, `kitchen: ${what}`);
}

/**
 * One progress out of two. The shared part, and then each proposal, comes whole from the side that got further, so that results
 * never mix. A proposal whose code changed on both sides (`retest`) is tested and decided again: nobody has tested the mix.
 */
export function merge(a, b, retest = []) {
  const group = (k) => (k.startsWith('merge-') ? 'merge' : k.match(/^p\d+/)?.[0] ?? '');
  const of = (s, g) => Object.entries(s.steps).filter(([k]) => group(k) === g);
  const slugs = (s) => s.proposals.map((p) => p.slug).join();
  const [lead, second] = ahead(b, a, (s) => of(s, '').length) ? [b, a] : [a, b];
  const other = second.epoch === lead.epoch ? second : lead; // steps from before a restart do not fit those from after it
  const out = { ...lead, status: 'stopped', proposals: [], overrides: { ...lead.overrides }, extraCycles: { ...lead.extraCycles }, pm: manager.combine(lead.pm, second.pm), plan: structuredClone(lead.plan), runs: Math.max(a.runs, b.runs), steps: Object.fromEntries([...of(lead, ''), ...of(a, 'merge'), ...of(b, 'merge')]) };
  lead.proposals.forEach((p, i) => {
    const side = slugs(lead) === slugs(other) && of(other, p.key).length > of(lead, p.key).length ? other : lead;
    const again = retest.includes(p.dir);
    out.proposals.push(again ? { ...side.proposals[i], outcome: null } : side.proposals[i]);
    out.extraCycles[p.key] = again ? 0 : side.extraCycles[p.key] ?? 0;
    if (side.overrides[p.key]) out.overrides[p.key] = true;
    for (const f of ['tests', 'tasks', 'dropped']) { delete out.plan[f][p.key]; if (side.plan[f][p.key] && !(again && f === 'tests')) out.plan[f][p.key] = side.plan[f][p.key]; }
    Object.assign(out.plan.skips, Object.fromEntries(Object.entries(side.plan.skips).filter(([k]) => k.startsWith(`${p.key}.`))));
    for (const [k, s] of of(side, p.key)) if (!again || !/\.(qa|ux|fix|decide)-/.test(k)) out.steps[k] = s;
  });
  return out;
}
