import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { splitIdeas } from '../public/split.js';
import { markdown } from '../public/markdown.js';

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

test('the server refuses other sites and paths outside a repository', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'foundry-web-')), port = 4700 + (process.pid % 200);
  const child = spawn(process.execPath, [join(import.meta.dirname, '../server.js')], { env: { ...process.env, PORT: port, FOUNDRY_ROOT: root, CLAUDE_BIN: 'false', TRACON_URL: 'http://127.0.0.1:9', FORGE_SKILL: 'README.md', HORMOZIFY_SKILL: 'README.md' } });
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
