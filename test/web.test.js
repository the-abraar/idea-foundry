import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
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

test('the server refuses other sites and paths outside a repository', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kitchen-web-')), port = 4700 + (process.pid % 200);
  const child = spawn(process.execPath, [join(import.meta.dirname, '../server.js')], { env: { ...process.env, PORT: port, KITCHEN_ROOT: root, CLAUDE_BIN: 'false', TRACON_URL: 'http://127.0.0.1:9', FORGE_SKILL: 'README.md', HORMOZIFY_SKILL: 'README.md' } });
  t.after(() => child.kill());
  await new Promise((r) => child.stdout.on('data', (d) => String(d).includes('http://localhost') && r()));
  const call = (path, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      let text = ''; res.on('data', (d) => { text += d; }).on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject).end(body);
  });
  const json = { 'content-type': 'application/json' };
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
