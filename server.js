import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join, sep } from 'node:path';
import { Engine } from './lib/engine.js';
import * as accounts from './lib/accounts.js';
import { killAll } from './lib/claude.js';
import { listFiles, log } from './lib/git.js';
import * as tracon from './lib/tracon.js';
import { SOURCES, updateSkill } from './lib/skills.js';

const PORT = Number(process.env.PORT || 4646);
const ROOT = process.env.KITCHEN_ROOT || import.meta.dirname;
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/split.js': 'split.js', '/markdown.js': 'markdown.js', '/dag.js': 'dag.js', '/words.js': 'words.js', '/style.css': 'style.css', '/icon.svg': 'icon.svg' };

try {
  for (const key of Object.keys(SOURCES)) console.log(updateSkill(key));
  console.log(tracon.download());
} catch (e) { console.error(e.message); process.exit(1); }

mkdirSync(ROOT, { recursive: true });
if (!existsSync(join(ROOT, 'owner.md'))) {
  copyFileSync(join(import.meta.dirname, 'owner.example.md'), join(ROOT, 'owner.md'));
  console.log('Made owner.md. Fill it in: every agent reads it.');
}

const engine = new Engine(ROOT);

class Bad extends Error { constructor(status, message) { super(message); this.status = status; } }

const SETTINGS = {
  mode: (v) => ['sequential', 'parallel'].includes(v),
  parallel: (v) => Number.isInteger(v) && v >= 2 && v <= 5,
  account: (v) => v === accounts.current() || accounts.list().some((a) => a.id === v && a.signedIn !== false),
  model: (v) => typeof v === 'string' && /^([a-z0-9][\w.:[\]-]{0,80})?$/i.test(v), // never starts with a dash: it becomes a command argument
  maxProposals: (v) => Number.isInteger(v) && v >= 1 && v <= 5,
  stopAtUsage: (v) => Number.isInteger(v) && v >= 10 && v <= 100,
  paused: (v) => typeof v === 'boolean',
};

async function readBody(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Bad(415, 'Send JSON.');
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk;
    if (text.length > 2_000_000) throw new Bad(413, 'That is too much text for one drop.');
  }
  try { return JSON.parse(text); } catch { throw new Bad(400, 'That is not valid JSON.'); }
}

function findIdea(id) {
  const idea = engine.ideas.get(id);
  if (!idea || idea.status === 'preparing') throw new Bad(404, 'No such idea.');
  return idea;
}

const started = Date.now();
function state() {
  return {
    started, accounts: accounts.list(), settings: engine.settings, usage: engine.usage[engine.settings.account] ?? {}, blockedBy: engine.blockedBy() ?? null, now: Date.now(),
    ideas: engine.sorted().map((i) => ({ ...i, path: engine.repo(i) })),
  };
}

async function readRepoFile(idea, path) {
  const repo = realpathSync(engine.repo(idea));
  if (!(await listFiles(repo)).includes(path)) throw new Bad(404, 'No such file.');
  const full = join(repo, path);
  if (!existsSync(full) || !realpathSync(full).startsWith(repo + sep)) throw new Bad(404, 'No such file.');
  const data = readFileSync(full);
  if (data.includes(0)) return '(binary file)';
  return data.length > 1_000_000 ? `${data.subarray(0, 1_000_000)}\n… cut at 1 MB` : data.toString();
}

async function api(req, url) {
  const [, , kind, id, what] = url.pathname.split('/').map(decodeURIComponent);
  const route = `${req.method} ${kind}${id ? '/:id' : ''}${what ? `/${what}` : ''}`;
  switch (route) {
    case 'GET state': return state();
    case 'GET tracon': return tracon.overview();
    case 'POST tracon/:id': await readBody(req); if (id !== 'start') throw new Bad(404, 'Not found.'); tracon.start(); return {};
    case 'GET tracon/:id/trace': { const nodes = await tracon.trace(id); if (!nodes) throw new Bad(404, 'TRACON no longer has this session.'); return { nodes }; }
    case 'GET tracon/:id/handover': { const brief = await tracon.handover(id); if (!brief) throw new Bad(404, 'TRACON no longer has this session.'); return { brief }; }
    case 'POST ideas': {
      const { ideas } = await readBody(req);
      if (!Array.isArray(ideas) || !ideas.length || ideas.length > 100 || !ideas.every((i) => typeof i === 'string' && i.trim())) throw new Bad(400, 'Send 1 to 100 ideas as text.');
      const added = [];
      for (const raw of ideas) added.push((await engine.addIdea(raw.trim())).id);
      return { added };
    }
    case 'POST settings': {
      const patch = await readBody(req);
      for (const [k, v] of Object.entries(patch)) if (!Object.hasOwn(SETTINGS, k) || !SETTINGS[k](v)) throw new Bad(400, `Bad setting: ${k}`);
      engine.updateSettings(patch);
      return state();
    }
    case 'POST ideas/:id/stop': await readBody(req); engine.stop(findIdea(id)); return {};
    case 'POST ideas/:id/resume': await readBody(req); engine.requeue(findIdea(id)); return {};
    case 'POST ideas/:id/override': // build it although Hormozify said no
    case 'POST ideas/:id/again': { // one more fix, test and decide cycle
      const { proposal } = await readBody(req);
      const idea = findIdea(id), p = idea.proposals.find((x) => x.key === proposal);
      const wanted = what === 'override' ? 'not_viable' : 'needs_work';
      if (p?.outcome !== wanted || engine.running.has(id)) throw new Bad(409, 'That is not possible in the current state.');
      if (what === 'override') idea.overrides[p.key] = true;
      else idea.extraCycles[p.key] = (idea.extraCycles[p.key] ?? 0) + 1;
      p.outcome = null;
      engine.requeue(idea);
      return {};
    }
    case 'GET ideas/:id/files': return listFiles(engine.repo(findIdea(id)));
    case 'GET ideas/:id/commits': return log(engine.repo(findIdea(id)));
    case 'GET ideas/:id/file': return { text: await readRepoFile(findIdea(id), url.searchParams.get('path')) };
    case 'GET ideas/:id/log': {
      const idea = findIdea(id), key = url.searchParams.get('step');
      if (!Object.hasOwn(idea.steps, key)) throw new Bad(404, 'No such step.');
      const file = engine.logFile(idea, key);
      return { text: existsSync(file) ? readFileSync(file, 'utf8').slice(-60_000) : '' };
    }
    default: throw new Bad(404, 'Not found.');
  }
}

createServer(async (req, res) => {
  const send = (status, type, body) => res.writeHead(status, {
    'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  }).end(body);
  try {
    // This server starts agents, so a web page you visit must not be able to talk to it.
    if (!HOSTS.includes(req.headers.host) || (req.headers.origin && !HOSTS.includes(req.headers.origin.replace('http://', '')))) throw new Bad(403, 'Open this from localhost.');
    const url = new URL(req.url, `http://${HOSTS[0]}`);
    if (url.pathname.startsWith('/api/')) return send(200, 'application/json', JSON.stringify(await api(req, url)));
    const file = Object.hasOwn(STATIC, url.pathname) && STATIC[url.pathname];
    if (!file) throw new Bad(404, 'Not found.');
    if (file === 'index.html') accounts.checkSignIns(); // so a reload shows an account you just signed in to
    send(200, TYPES[extname(file)], readFileSync(join(import.meta.dirname, 'public', file)));
  } catch (e) {
    if (!e.status) console.error(e);
    send(e.status ?? 500, 'application/json', JSON.stringify({ error: e.message }));
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`Idea Kitchen: http://localhost:${PORT}`);
  engine.tick();
});

for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(0));
process.on('exit', () => { killAll(); tracon.stop(); });
