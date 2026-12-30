import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { splitIdeas } from '../public/split.js';
import { markdown } from '../public/markdown.js';
import { kitchenLine, timeLeft } from '../public/words.js';

test('splitting a paste into ideas', () => {
  assert.deepEqual(splitIdeas(''), []);
  assert.deepEqual(splitIdeas('one idea\n\n- with\n- points'), ['one idea\n\n- with\n- points']);
  assert.deepEqual(splitIdeas('1. first\n   more\n2) second\n'), ['first\n   more', 'second']);
  assert.deepEqual(splitIdeas('- a\n- b\n---\nc'), ['- a\n- b', 'c']);
});

test('markdown escapes what agents quote from the web', () => {
  const html = markdown('# <img src=x onerror=alert(1)>\n[x](javascript:alert(1)) [ok](https://a.b/c"onclick=x)\n\n| a | b |\n|---|---|\n| 1 \\| 2 | `<b>` |\n\n- one\n- two');
  assert.doesNotMatch(html, /<img|<b>|href="javascript|"onclick/);
  assert.match(html, /<td>1 \| 2<\/td>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
});

test('time left in a usage window, around a reset', () => {
  const now = 1_800_000_000_000, h = 3_600_000;
  const cases = [['five_hour', 3.5 * h, '3.5 of 5 hours left'], ['five_hour', 5 * h, '5 of 5 hours left'], ['five_hour', 1000, '1 min left'],
    ['five_hour', 0, '5 of 5 hours left'], ['five_hour', -1000, '5 of 5 hours left'], ['seven_day', 100.8 * h, '4.2 of 7 days left'], ['seven_day', 6.5 * h, '6.5 hours left'], ['seven_day', -h, '7 of 7 days left']];
  for (const [key, left, text] of cases) assert.equal(timeLeft(key, now + left, now), text);
});

test('an agent keeps its kitchen line; a fix is not a build', () => {
  const step = { stage: 'build', startedAt: 1_800_000_000_000 };
  assert.equal(kitchenLine('p1.build-1', step), kitchenLine('p1.build-1', { ...step }));
  assert.match(kitchenLine('p1.fix-1', step), /Glazing|salt/);
  assert.match(kitchenLine('p1.build-1', step), /Baking|Frying|momos|dough/);
});

let ports = 4700 + (process.pid % 200);
async function serve(t, env = {}) {
  const root = mkdtempSync(join(tmpdir(), 'kitchen-web-')), port = ports++;
  const child = spawn(process.execPath, [join(import.meta.dirname, '../server.js')], { env: { ...process.env, PORT: port, KITCHEN_ROOT: root, CLAUDE_BIN: 'false', TRACON_URL: 'http://127.0.0.1:9', FORGE_SKILL: 'README.md', HORMOZIFY_SKILL: 'README.md', ...env } });
  t.after(() => child.kill());
  await new Promise((r) => child.stdout.on('data', (d) => String(d).includes('http://localhost') && r()));
  const call = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      let text = ''; res.on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject).end(body);
  });
  const post = (path, body) => call(path, { method: 'POST', headers: json, body: JSON.stringify(body) });
  return { root, port, call, post };
}
const json = { 'content-type': 'application/json' };

test('sharing an idea through the page: agree, create, invite, join elsewhere', async (t) => {
  const hub = mkdtempSync(join(tmpdir(), 'kitchen-hub-')), env = { GH_BIN: join(import.meta.dirname, 'fake-gh.js'), KITCHEN_HUB: hub };
  mkdirSync(join(hub, 'demo-cook'));
  const [a, b, open] = await Promise.all([serve(t, env), serve(t, env), serve(t, { ...env, FAKE_GH_PUBLIC: '1' })]);
  const page = async (k) => JSON.parse((await k.call('/api/ideas/my-idea/share')).text);
  for (const k of [a, open]) {
    await k.post('/api/settings', { paused: true });
    await k.post('/api/ideas', { ideas: ['My idea'] });
    assert.equal((await k.post('/api/ideas/my-idea/share', { name: 'Ada', agree: true })).status, 409, 'not while it is queued');
    await k.post('/api/ideas/my-idea/stop', {});
  }
  const before = await page(a);
  assert.equal(before.ownerInside, true);
  assert.ok(before.files > 2 && before.authors.length === 1);
  assert.equal((await a.post('/api/ideas/my-idea/share', { name: 'Ada' })).status, 400, 'not without agreeing');
  assert.equal((await a.post('/api/ideas/my-idea/share', { name: 'Ada\n- **Who:** Bo', agree: true })).status, 400);
  const done = await a.post('/api/ideas/my-idea/share', { name: 'Ada', agree: true });
  assert.equal(done.status, 200, done.text);
  assert.equal((await a.post('/api/ideas/my-idea/invite', { user: '../../x' })).status, 400);
  assert.equal((await a.post('/api/ideas/my-idea/invite', { user: 'bo' })).status, 200);
  const after = await page(a);
  assert.deepEqual([after.flag, after.news, after.people], [null, 'same', { members: ['demo-cook'], invited: ['bo'] }]);

  assert.equal((await b.post('/api/join', { repo: 'ext::sh -c x', name: 'Bo' })).status, 400);
  assert.equal((await b.post('/api/join', { repo: 'demo-cook/missing', name: 'Bo' })).status, 409);
  assert.deepEqual(JSON.parse((await b.post('/api/join', { repo: 'https://github.com/demo-cook/idea-my-idea', name: 'Bo' })).text), { id: 'idea-my-idea' });

  const refused = await open.post('/api/ideas/my-idea/share', { name: 'Eve', agree: true });
  assert.equal(refused.status, 409, 'the name is taken');
  await open.post('/api/ideas', { ideas: ['Other'] });
  await open.post('/api/ideas/other/stop', {});
  assert.match((await open.post('/api/ideas/other/share', { name: 'Eve', agree: true })).text, /not private, so nothing was sent/);
});

test('the server refuses other sites and paths outside a repository', async (t) => {
  const { root, call } = await serve(t);
  assert.ok(existsSync(join(root, 'owner.md')), 'a first start makes owner.md');
  assert.equal((await call('/')).status, 200);
  assert.equal((await call('/api/state', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call('/api/ideas', { method: 'POST', headers: { ...json, origin: 'https://evil.example' }, body: '{"ideas":["x"]}' })).status, 403);
  assert.equal((await call('/api/ideas', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"ideas":["x"]}' })).status, 415);
  assert.equal((await call('/api/settings', { method: 'POST', headers: json, body: '{"model":"--evil"}' })).status, 400);
  assert.equal((await call('/api/settings', { method: 'POST', headers: json, body: '{"account":"../../elsewhere"}' })).status, 400);
  assert.equal((await call('/api/settings', { method: 'POST', headers: json, body: '{"model":"claude-opus-5-6"}' })).status, 200);
  await call('/api/settings', { method: 'POST', headers: json, body: '{"paused":true}' });
  assert.equal((await call('/api/ideas', { method: 'POST', headers: json, body: '{"ideas":["My idea"]}' })).status, 200);
  assert.match((await call('/api/ideas/my-idea/file?path=IDEA.md')).text, /My idea/);
  for (const p of ['../../owner.md', '.git/config', '/etc/hosts']) assert.equal((await call(`/api/ideas/my-idea/file?path=${encodeURIComponent(p)}`)).status, 404);
});

test('housekeeping through the page: write, add, answer; nothing that was sent can be changed', async (t) => {
  const { root, post, call } = await serve(t, { CLAUDE_BIN: join(import.meta.dirname, 'fake-claude.js') });
  const idea = async () => JSON.parse((await call('/api/state')).text).ideas[0];
  const until = async (ok) => { for (let i = 0; i < 500; i++) { const x = await idea(); if (ok(x)) return x; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timed out'); };
  const question = { question: 'Go?', why: '', options: ['Yes'], meanwhile: '', urgency: 'now', importance: 'vital', pause: true };
  await post('/api/ideas', { ideas: [`HOPELESS\nAT developer ${JSON.stringify({ questions: [question] })}`] });
  const { id, pm } = await until((i) => i.status === 'waiting');
  for (const text of ['', '  ', 5, 'x'.repeat(20_001)]) assert.equal((await post(`/api/ideas/${id}/append`, { text })).status, 400);
  assert.equal((await post(`/api/ideas/${id}/append`, { text: 'In Bangla' })).status, 200);
  assert.equal((await post(`/api/ideas/${id}/message`, { text: 'Hello' })).status, 200);
  await until((i) => i.pm.chat.some((c) => c.who === 'pm') && !i.pm.inbox.length && !i.thinking);
  assert.equal((await post(`/api/ideas/${id}/answer`, { question: 'q-00000000', text: 'Yes' })).status, 409);
  assert.equal((await post(`/api/ideas/${id}/answer`, { question: pm.questions[0].id, text: 'Yes' })).status, 200);
  assert.equal((await post(`/api/ideas/${id}/answer`, { question: pm.questions[0].id, text: 'No' })).status, 409);
  await until((i) => i.status === 'no_survivor');
  assert.ok(existsSync(join(root, 'ideas', id, 'additions/1.md')));
  assert.equal((await post('/api/settings', { pmModel: '--evil' })).status, 400);
});

test('the public address asks for the password, whatever the visitor claims to be', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kitchen-public-')), port = 5000 + (process.pid % 200), password = 'a-long-test-password';
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'public.json'), JSON.stringify({ host: 'k.example.ts.net', password, port }));
  const k = await serve(t, { KITCHEN_ROOT: root });
  const login = (text) => ({ authorization: `Basic ${Buffer.from(text).toString('base64')}` });
  const ask = (headers, path = '/api/state', method = 'GET', body) => new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, method, headers: { host: 'k.example.ts.net', ...headers } }, (res) => { res.resume(); resolve(res); }).on('error', reject).end(body);
  });
  const status = async (...a) => (await ask(...a)).statusCode;
  const asked = await ask({});
  assert.equal(asked.statusCode, 401);
  assert.match(asked.headers['www-authenticate'], /^Basic /);
  assert.equal(await status({}, '/'), 401, 'the page itself too');
  for (const wrong of ['cook:wrong', 'cook:', '', password.slice(1)]) assert.equal(await status(login(wrong)), 401);
  assert.equal(await status({ host: `localhost:${k.port}` }), 403, 'claiming to be localhost does not help');
  assert.equal(await status({ host: `localhost:${port}`, ...login(`cook:${password}`) }), 403);
  assert.equal(await status(login(`cook:${password}`)), 200);
  const save = (origin) => status({ ...json, ...login(`cook:${password}`), origin }, '/api/settings', 'POST', '{"paused":true}');
  assert.equal(await save('https://evil.example'), 403);
  assert.equal(await save('https://k.example.ts.net'), 200);
  assert.equal((await k.call('/api/state')).status, 200, 'localhost needs no password');
  assert.equal((await k.call('/api/state', { headers: { host: 'k.example.ts.net', ...login(`cook:${password}`) } })).status, 403);
});

test('a short password keeps the public address closed', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kitchen-public-')), port = 5200 + (process.pid % 200);
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'public.json'), JSON.stringify({ host: 'k.example.ts.net', password: 'short', port }));
  const k = await serve(t, { KITCHEN_ROOT: root });
  assert.equal((await k.call('/api/state')).status, 200);
  await assert.rejects(new Promise((resolve, reject) => { request({ host: '127.0.0.1', port }, resolve).on('error', reject).end(); }), /ECONNREFUSED/);
});
