import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { dag, layout } from '../public/dag.js';

process.env.CLAUDE_BIN = join(import.meta.dirname, 'fake-claude.js');
const { Engine } = await import('../lib/engine.js');
const tracon = await import('../lib/tracon.js');

test('TRACON gives a stopped agent\'s work to the next one, and its token count', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kitchen-tracon-')));
  writeFileSync(join(root, 'owner.md'), 'x');
  const flight = (cwd, flightCallsign, totalTokens) => ({ cwd, flightCallsign, flightState: 'landed', subagents: [], fuelMetrics: { totalTokens, burnRatePerMin: 0 } });
  const server = createServer((req, res) => {
    const callsign = new URL(req.url, 'http://x').searchParams.get('flight');
    res.end(JSON.stringify(req.url.startsWith('/api/handover') ? { brief: `work of ${callsign}` }
      : { accounts: [], flights: [flight('/elsewhere', 'CL-X-ABCD', 1), flight(join(root, 'ideas/forgetful-hopeless'), 'CL-GRR-ABCD', 4200)] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  process.env.TRACON_URL = `http://127.0.0.1:${server.address().port}`;

  const engine = new Engine(root, { poll: 20, online: async () => true });
  const idea = await engine.addIdea('FORGETFUL HOPELESS');
  while (['queued', 'running'].includes(idea.status)) await sleep(20);
  assert.equal(idea.status, 'no_survivor');
  const critics = readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter((c) => c.role === 'Critic');
  assert.deepEqual(critics.map((c) => c.notes), [undefined, 'work of CL-GRR-ABCD']);
  assert.equal(idea.steps['critic-1'].tokens, 4200);
  assert.ok(existsSync(join(root, 'ideas/forgetful-hopeless/forge/round-1/critique.md')));

  const seen = await tracon.overview();
  assert.ok(seen.running && seen.flights.length === 2);
  process.env.TRACON_URL = 'http://127.0.0.1:9';
  assert.equal((await tracon.overview()).running, false);
  assert.equal(await tracon.handoverFor(root, 'abcd'), null);
});

test('the DAG puts children below parents, parallel calls side by side, and survives a loop', () => {
  const n = (id, parent) => ({ id, parent, kind: 'tool', label: `<${id}>`, start: 0, end: 1500 });
  const { at } = layout([n('a'), n('b', 'a'), n('c', 'a'), n('d', 'c')]);
  assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => at.get(id).row), [0, 1, 1, 2]);
  assert.notEqual(at.get('b').x, at.get('c').x);
  assert.equal(layout([n('x', 'y'), n('y', 'x')]).at.size, 2);
  assert.doesNotMatch(dag([n('a')]), /<a>/);
  assert.match(dag([]), /<svg/);
});
