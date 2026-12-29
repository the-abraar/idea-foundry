import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateSkill } from '../lib/skills.js';

test('a skill is fetched from its repository, updated on the next start, and still there offline', () => {
  const root = mkdtempSync(join(tmpdir(), 'foundry-skill-')), repo = join(root, 'upstream'), dir = join(root, 'copy'), file = join(dir, 'SKILL.md');
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a]);
  const publish = (text) => { writeFileSync(join(repo, 'SKILL.md'), text); git('add', '.'); git('commit', '-qm', text); };
  const update = () => updateSkill('x', { name: 'X', repo }, dir, file);
  execFileSync('git', ['init', '-q', repo]);
  publish('one');
  update();
  assert.equal(readFileSync(file, 'utf8'), 'one');
  publish('two');
  assert.match(update(), /upstream at/);
  assert.equal(readFileSync(file, 'utf8'), 'two');
  renameSync(repo, `${repo}-gone`);
  assert.match(update(), /copy from the last start/);
  assert.throws(() => updateSkill('x', { name: 'X', repo }, join(root, 'new'), join(root, 'new/SKILL.md')), /Could not download X/);
});
