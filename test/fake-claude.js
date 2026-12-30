#!/usr/bin/env node
// Stands in for `claude -p`: writes the files the prompt asks for and answers in the requested shape.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

if (process.argv[2] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
const prompt = readFileSync(0, 'utf8');
const role = prompt.match(/Your role: ([^.,\n]+)/)?.[1] ?? '';
const say = (o) => console.log(JSON.stringify(o));
const idea = readFileSync('IDEA.md', 'utf8');
say({ type: 'system', subtype: 'init', session_id: 'abcd1234-0000', model: process.argv.includes('--model') ? process.argv[process.argv.indexOf('--model') + 1] : 'claude-opus-5-6' });
const isManager = role === 'Manager', section = (title) => prompt.split(`\n# ${title}\n`)[1]?.split('\n\n# ')[0] ?? '';
const once = (name) => { const f = `../../${name}`; // the test's own root folder
  if (existsSync(f)) return false; writeFileSync(f, ''); return true; };
const flag = (name) => process.argv[process.argv.indexOf(name) + 1];
appendFileSync(isManager ? '../../manager.jsonl' : '../../calls.jsonl', `${JSON.stringify({ role, ...(process.argv.includes('--effort') && { effort: flag('--effort') }), ...(process.argv.includes('--tools') && { tools: flag('--tools') }), ...((isManager || idea.includes('PROMPTS')) && { prompt }), idea: idea.trim(), t: Date.now(), retry: prompt.includes('An earlier attempt'), notes: prompt.match(/<notes>\n(.*)\n<\/notes>/)?.[1] })}\n`);

if (idea.includes('LIMIT') && role === 'Developer' && once('limit')) {
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.ceil(Date.now() / 1000) + 1, unifiedWindows: {} } });
  say({ type: 'result', is_error: true, api_error_status: 429, result: 'limit', total_cost_usd: 0 });
  process.exit(1);
}
if (idea.includes('SLOW') && role === 'Developer') await new Promise((r) => setTimeout(r, 60_000));
if (idea.includes('SLUGGISH') && role === 'Developer' && once('sluggish')) await new Promise((r) => setTimeout(r, 2500));
if (idea.includes('NOPM') && isManager) { console.error('boom'); process.exit(1); }
if (process.env.FAKE_DELAY) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_DELAY) / (isManager ? 3 : 1)));
if (idea.includes('PAR')) await new Promise((r) => setTimeout(r, 40));
if (idea.includes('CRASH') && role === 'Critic' && !existsSync('../../heal')) { console.error('boom'); process.exit(1); }

const files = prompt.match(/Files you must write: (.+)/)?.[1].split(', ') ?? [];
const skip = idea.includes('FORGETFUL') && role === 'Critic' && once('forget');
if (!skip) for (const f of files) { mkdirSync(dirname(f), { recursive: true }); appendFileSync(f, `# ${f}\nby ${role}\n`); }

if (role === 'Merger' && !idea.includes('CLUMSY')) for (const f of prompt.match(/conflict marks: (.+)/)?.[1].split(', ') ?? []) { // keep both sides
  writeFileSync(f, readFileSync(f, 'utf8').split('\n').filter((l) => !/^(<<<<<<<|=======|>>>>>>>)/.test(l)).join('\n'));
}

const SAMPLE = { title: idea.split('\n')[0].slice(0, 40).trim(), price: '$9 a month', one_line: 'Sample text from the fake agent.', slug: 'sample' };
const fill = (s, key) => {
  if (s.enum) return s.enum[0];
  if (s.type === 'object') return Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, fill(v, k)]));
  if (s.type === 'array') return s.minItems ? [fill(s.items)] : [];
  return { string: SAMPLE[key] ?? 'Sample text from the fake agent.', integer: 0, number: key === 'hormozi_score' || (key === 'score' && role === 'Product manager') ? 72 : 8, boolean: true }[s.type];
};
const out = fill(JSON.parse(process.argv[process.argv.indexOf('--json-schema') + 1]));
if (isManager) manage(out);
/** Goes along with the recipe, unless told otherwise: a message `PM{json}`, or lines `AT step {json}` in the idea, each used once. */
function manage(o) {
  for (const k of Object.keys(o)) o[k] = Array.isArray(o[k]) ? [] : '';
  const news = section('New since your last turn'), step = section('Now').match(/recipe is ".*?" \(([^)]+)\)/)?.[1] ?? (section('Now').startsWith('The recipe is finished') ? 'end' : '');
  o.next = { go: 'as_is', instructions: '', model: '', effort: '' };
  if (/OWNER (WROTE|ADDED|ANSWERED)/.test(news)) o.reply = 'Sample answer from the fake PM.';
  if (process.env.FAKE_DELAY) sample(o, step);
  const orders = [...news.matchAll(/PM(\{.*\})/g)].map((m) => m[1]);
  for (const [, at, json] of idea.matchAll(/^AT (\S+) (\{.*\})$/gm)) if (at === step && (idea.includes('DITHER') || once(`at-${at}-${process.cwd().split('/').pop()}`))) orders.push(json);
  for (const json of orders) { const { next, ...rest } = JSON.parse(json); Object.assign(o, rest); Object.assign(o.next, next); }
}
/** Something to look at in demo mode. */
function sample(o, step) {
  const about = step.split('.').pop(), d = (title, why) => o.decisions.push({ title, why, replaces: '' });
  o.status = `Sample status from the fake PM. ${step === 'end' ? 'Everything in the recipe is finished.' : step ? `Next is ${step}.` : 'Nothing new.'}`;
  if (/^(critic|qa)-/.test(about)) o.interim = ['Sample: one round for now, more if it finds something big'];
  if (step && step !== 'developer') o.log = [`Sample: the agent before ${step} finished`];
  if (step === 'developer') d('Sample: long research', 'Sample reason: the market is unknown.');
  if (about === 'pm-market') d('Sample: sell to small bike shops first', 'Sample reason: they answered most reviews.');
  if (about === 'pm-plan') { const old = section('Decisions in force').match(/\[(d-\w+)\] Sample: sell/)?.[1]; if (old) o.decisions.push({ title: 'Sample: sell to courier firms first', why: 'Sample reason: they pay more.', replaces: old }); }
  if (about === 'pm-requirements' && !prompt.includes('Sample: which name')) o.questions = [{ question: 'Sample: which name do you prefer?', why: 'It is on every page.', options: ['Spoke', 'Pedal'], meanwhile: 'I use Spoke.', urgency: 'soon', importance: 'normal', pause: false }];
  if (/^build-1/.test(about)) { o.next.model = 'claude-sonnet-5-6'; o.next.effort = 'medium'; }
}
if (role === 'Researcher') {
  out.proposals = ['best', 'second', 'weak'].map((slug) => ({ slug, title: `Proposal "${slug}"`, one_line: SAMPLE.one_line }));
  mkdirSync('forge/research', { recursive: true });
  for (const { slug } of out.proposals) if (!(slug === 'weak' && idea.includes('LOSTFILE') && once('lost'))) writeFileSync(`forge/research/${slug}.md`, `# ${slug}\n`);
}
if (role === 'Checker') {
  const p = (slug, rank, verdict) => ({ slug, title: `Proposal "${slug}"`, one_line: SAMPLE.one_line, rank, verdict, open_fatal: 0, scores: { novelty: 3, validity: 3, feasibility: 3, impact: 3 } });
  out.proposals = [p('second', 2, 'advance'), p('best', 1, 'advance'), p('weak', 3, 'drop'), p('../../made-up', 4, 'advance')];
  if (idea.includes('HOPELESS')) for (const x of out.proposals) x.verdict = 'drop';
}
if (role === 'Reviewer') {
  const p = (slug, rank, verdict, open_fatal = 0) => ({ ...fill(JSON.parse(process.argv[process.argv.indexOf('--json-schema') + 1]).properties.proposals.items), slug, title: `Proposal "${slug.replace(/\W/g, '')}"`, rank, verdict, open_fatal });
  out.proposals = idea.includes('HOPELESS') ? [p('bad', 1, 'drop')]
    : [p('../../second', 2, 'advance'), p('best', 1, prompt.includes('round 1') ? 'revise' : 'advance'), p('poor', 3, 'drop'), p('broken', 4, 'revise', prompt.includes('round 1') ? 1 : 0)];
}
if (role === 'decide whether building this makes financial sense' && prompt.includes('(slug best)')) out.viable = 'no';
if (role === 'QA' && (prompt.includes('round 1') || idea.includes('BUGGY'))) { out.verdict = 'fail'; out.bugs = [{ severity: 'blocker', title: 'it breaks' }]; }
if (role === 'Product manager' && 'decision' in out && !idea.includes('EAGER')) out.decision = 'needs_work';
say({ type: 'assistant', message: { content: [{ type: 'text', text: `I am ${role}` }] } });
say({ type: 'result', is_error: false, structured_output: out, total_cost_usd: 0.01 });
