import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { current, envFor, list } from '../lib/accounts.js';

test('accounts are found, and choosing one changes only what decides the account', () => {
  const home = mkdtempSync(join(tmpdir(), 'kitchen-home-'));
  for (const d of ['.claude', '.claude-work', '.claude-old', '.claudette']) mkdirSync(join(home, d));
  writeFileSync(join(home, '.claude.json'), '{"oauthAccount":{}}');
  writeFileSync(join(home, '.claude-work/.claude.json'), '{"oauthAccount":{}}');
  writeFileSync(join(home, '.claude-work/settings.json'), '{"model":"sonnet"}');
  assert.deepEqual(list(home), [{ id: '.claude', name: 'claude', signedIn: undefined, defaultModel: '' }, { id: '.claude-work', name: 'claude-work', signedIn: undefined, defaultModel: 'sonnet' }]);

  const env = { PATH: 'p', CLAUDE_CONFIG_DIR: join(home, '.claude-work'), ANTHROPIC_API_KEY: 'k' };
  assert.equal(current(env, home), '.claude-work');
  assert.equal(current({}, home), '.claude');
  assert.deepEqual(envFor('.claude-work', env, home), env);
  assert.deepEqual(envFor('.claude', env, home), { PATH: 'p' });
  assert.deepEqual(envFor('.claude-work', { PATH: 'p' }, home), { PATH: 'p', CLAUDE_CONFIG_DIR: join(home, '.claude-work') });
});
