import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join, sep } from 'node:path';
import { Engine } from './lib/engine.js';
import * as accounts from './lib/accounts.js';
import { killAll } from './lib/claude.js';
import { listFiles, log } from './lib/git.js';
import * as share from './lib/share.js';
import * as tracon from './lib/tracon.js';
import { SOURCES, updateSkill } from './lib/skills.js';

const PORT = Number(process.env.PORT || 4646);
const ROOT = process.env.KITCHEN_ROOT || import.meta.dirname;
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/split.js': 'split.js', '/markdown.js': 'markdown.js', '/dag.js': 'dag.js', '/words.js': 'words.js', '/housekeeping.js': 'housekeeping.js', '/style.css': 'style.css', '/icon.svg': 'icon.svg' };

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
  chain: (v) => ['pm', 'long', 'short'].includes(v),
  pmModel: (v) => SETTINGS.model(v),
  maxAgents: (v) => Number.isInteger(v) && v >= 5 && v <= 1000,
  cook: (v) => typeof v === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,39}$/u.test(v),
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

function words(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Bad(400, 'Write something first.');
  if (text.length > 20_000) throw new Bad(400, 'That is too long. Send at most 20,000 characters at a time.');
  return text.trim();
}

function findIdea(id) {
  const idea = engine.ideas.get(id);
  if (!idea || idea.status === 'preparing') throw new Bad(404, 'No such idea.');
  return idea;
}

// ---- shared ideas ----
const seen = new Map(); // idea id -> { at, page }: the page asks every 2 seconds, GitHub is asked every 30
async function sharePage(idea) {
  const old = seen.get(idea.id);
  if (old && Date.now() - old.at < 30_000) return old.page;
  const page = (async () => {
    const repo = engine.repo(idea), user = await share.login();
    if (!idea.shared) return { login: user, ownerInside: !idea.shareable, ...await share.preview(repo) };
    let error = null;
    if (!engine.running.has(idea.id)) await engine.net(idea, share.fetch).catch((e) => { error = e.message; });
    const [flag, news, people] = await Promise.all([share.readFlag(repo), share.relation(repo), share.people(idea.shared.name)]);
    return { login: user, flag: flag.cooking && !share.isStale(flag) ? { who: flag.who, since: flag.since, mine: flag.kitchen === engine.kitchen } : null, news, people, error };
  })();
  seen.set(idea.id, { at: Date.now(), page });
  page.catch(() => seen.delete(idea.id));
  return page;
}
const cook = (name) => { if (!SETTINGS.cook(name)) throw new Bad(400, 'Choose a kitchen name: letters and numbers, at most 40.'); engine.updateSettings({ cook: name }); };
/** Errors here are for the person, such as "not signed in" or "no such repository". */
const tell = (promise) => promise.catch((e) => { throw e.status ? e : new Bad(409, e.message); });

const started = Date.now();
function state() {
  return {
    started, accounts: accounts.list(), settings: engine.settings, usage: engine.usage[engine.settings.account] ?? {}, blockedBy: engine.blockedBy() ?? null, now: Date.now(), memory: engine.memory,
    ideas: engine.sorted().map((i) => ({ ...i, path: engine.repo(i), doing: engine.doing.get(i.id) ?? '', thinking: engine.thinking.has(i.id) })),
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
      const { ideas, shareable } = await readBody(req);
      if (!Array.isArray(ideas) || !ideas.length || ideas.length > 100 || !ideas.every((i) => typeof i === 'string' && i.trim())) throw new Bad(400, 'Send 1 to 100 ideas as text.');
      const added = [];
      for (const raw of ideas) added.push((await engine.addIdea(raw.trim(), { shareable: shareable === true })).id);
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
      engine.tell(idea, 'button', what === 'override' ? `Build "${p.title}" anyway.` : `Run another fix and test round for "${p.title}".`);
      engine.requeue(idea);
      return {};
    }
    // The owner can add to an idea and talk to its PM at any time. There is no route that changes or removes a text.
    case 'POST ideas/:id/message': engine.tell(findIdea(id), 'message', words((await readBody(req)).text)); return {};
    case 'POST ideas/:id/append': engine.tell(findIdea(id), 'addition', words((await readBody(req)).text)); return {};
    case 'POST ideas/:id/answer': {
      const { question, text } = await readBody(req), idea = findIdea(id), answer = words(text);
      if (!idea.pm.questions.some((q) => q.id === question && q.state === 'open')) throw new Bad(409, 'This question is already settled.');
      engine.answer(idea, question, answer);
      return {};
    }
    case 'POST ideas/:id/forget': engine.forget(findIdea(id), (await readBody(req)).memory); return {};
    case 'POST ideas/:id/nudge': { await readBody(req); const idea = findIdea(id); idea.pm.error = null; engine.talk(idea).catch((e) => console.error(e)); return {}; }
    case 'POST join': {
      const { repo, name } = await readBody(req), full = share.repoName(repo);
      if (!full) throw new Bad(400, 'Give the repository as owner/name or its github.com address.');
      cook(name);
      return { id: (await tell(engine.join({ name: full, url: share.urlOf(full) }))).id };
    }
    case 'GET ideas/:id/share': return sharePage(findIdea(id));
    case 'POST ideas/:id/share': {
      const { name, agree } = await readBody(req), idea = findIdea(id);
      if (idea.shared) throw new Bad(409, 'This idea is already shared.');
      if (engine.running.has(id) || idea.status === 'queued') throw new Bad(409, 'Stop this idea first.');
      if (agree !== true) throw new Bad(400, 'Agree to what the others will see first.');
      cook(name);
      await tell((async () => { const full = await share.createRepo(`idea-${idea.id}`); await engine.share(idea, { name: full, url: share.urlOf(full) }); })());
      seen.delete(id);
      return {};
    }
    case 'POST ideas/:id/invite': {
      const { user } = await readBody(req), idea = findIdea(id);
      if (!idea.shared || !/^[a-z\d](-?[a-z\d]){0,38}$/i.test(user)) throw new Bad(400, 'Give a GitHub username.');
      await tell(share.invite(idea.shared.name, user));
      seen.delete(id);
      return {};
    }
    case 'POST ideas/:id/pull': {
      await readBody(req);
      const idea = findIdea(id);
      if (!idea.shared) throw new Bad(409, 'This idea is not shared.');
      await tell(engine.pull(idea));
      seen.delete(id);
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

// ---- the public address (optional) ----
// data/public.json: { "host": "name.example.ts.net", "password": "...", "port": 4648 }. A tunnel sends visitors to that port.
// It is a port of its own because a visitor chooses the Host header: "localhost" there must not get around the password.
function readPublic() {
  const file = join(ROOT, 'data', 'public.json');
  if (!existsSync(file)) return null;
  try {
    const { host, password, port = 4648 } = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof host !== 'string' || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) throw new Error('"host" must be a plain name such as name.example.ts.net');
    // ponytail: no limit on wrong guesses, so the password has to be long; add a limit if short ones are ever wanted
    if (typeof password !== 'string' || password.length < 16) throw new Error('"password" needs at least 16 characters');
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === PORT) throw new Error(`"port" must be a free port other than ${PORT}`);
    return { host, password, port };
  } catch (e) { console.error(`The public address stays closed. data/public.json: ${e.message}`); return null; }
}
const digest = (text) => createHash('sha256').update(text).digest();
/** Any user name will do: only the password counts. */
function knows(password, header = '') {
  const given = Buffer.from(header.replace(/^Basic /i, ''), 'base64').toString();
  return timingSafeEqual(digest(given.slice(given.indexOf(':') + 1)), digest(password));
}

const handler = (hosts, origins, password) => async (req, res) => {
  const send = (status, type, body) => res.writeHead(status, {
    'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  }).end(body);
  try {
    // This server starts agents, so a web page you visit must not be able to talk to it.
    if (!hosts.includes(req.headers.host) || (req.headers.origin && !origins.includes(req.headers.origin))) throw new Bad(403, password ? 'Wrong address.' : 'Open this from localhost.');
    if (password && !knows(password, req.headers.authorization)) {
      res.setHeader('www-authenticate', 'Basic realm="Idea Kitchen", charset="UTF-8"');
      throw new Bad(401, 'This kitchen needs its password.');
    }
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
};

const open = readPublic();
if (open) {
  createServer(handler([open.host], [`https://${open.host}`], open.password))
    .on('error', (e) => console.error(`The public address stays closed: ${e.message}`))
    .listen(open.port, '127.0.0.1', () => console.log(`Public, with a password: https://${open.host} (send the tunnel to port ${open.port})`));
}
createServer(handler(HOSTS, HOSTS.map((h) => `http://${h}`))).listen(PORT, '127.0.0.1', () => {
  console.log(`Idea Kitchen: http://localhost:${PORT}`);
  engine.tick();
});

for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(0));
process.on('exit', () => { killAll(); tracon.stop(); });
