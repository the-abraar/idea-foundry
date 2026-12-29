// The skills live in their own repositories and are never copied into this one. Each start fetches the newest version.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const SOURCES = {
  forge: { name: 'ProposalForge', repo: 'https://github.com/the-abraar/proposal-forge', file: 'skills/proposal-forge/SKILL.md', local: process.env.FORGE_SKILL },
  hormozify: { name: 'Hormozify', repo: 'https://github.com/the-abraar/hormozify', file: 'skills/hormozify/SKILL.md', local: process.env.HORMOZIFY_SKILL },
};

const DIR = resolve(import.meta.dirname, '../skills');
const pathOf = (key, s) => (s.local ? resolve(s.local) : join(DIR, key, s.file));
export const SKILLS = Object.fromEntries(Object.entries(SOURCES).map(([key, s]) => [key, pathOf(key, s)]));

/** Fetch the newest version of a skill. Offline, the copy from the last start is used. */
export function updateSkill(key, { repo, local, name } = SOURCES[key], dir = join(DIR, key), file = SKILLS[key]) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  let note = `local file ${local}`;
  if (!local) {
    mkdirSync(dir, { recursive: true });
    if (!existsSync(join(dir, '.git'))) git('init', '-q');
    try {
      git('fetch', '-q', '--depth', '1', repo, 'HEAD');
      git('reset', '-q', '--hard', 'FETCH_HEAD');
      note = `${repo} at ${git('log', '-1', '--format=%h, %cs').trim()}`;
    } catch (e) {
      if (!existsSync(file)) throw new Error(`Could not download ${name} from ${repo}\n${e.stderr || e.message}`);
      note = `could not reach ${repo}, using the copy from the last start`;
    }
  }
  if (!existsSync(file)) throw new Error(`${name} has no file ${file}`);
  return `${name}: ${note}`;
}
