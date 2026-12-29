// Claude Code keeps each account in its own folder: ~/.claude, or ~/.claude-NAME chosen through CLAUDE_CONFIG_DIR.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const read = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } };

/** The account of the shell that started the server. */
export function current(env = process.env, home = homedir()) {
  const dir = env.CLAUDE_CONFIG_DIR;
  return !dir || dirname(dir) === home ? basename(dir || '.claude') : dir;
}

const signedIn = new Map(); // account -> what Claude Code said last; a folder can name an account that has since signed out

/** Ask Claude Code which accounts are signed in. Uses no tokens. */
export const checkSignIns = () => Promise.all(list().map(({ id }) => new Promise((done) => {
  execFile(process.env.CLAUDE_BIN || 'claude', ['auth', 'status'], { env: envFor(id), timeout: 20_000 }, (_, stdout) => { // exits 1 when signed out
    try { signedIn.set(id, JSON.parse(stdout).loggedIn); } catch { signedIn.delete(id); }
    done();
  });
})));

/** The accounts on this computer, with the model each one uses when none is chosen. signedIn is undefined until checked. */
export function list(home = homedir()) {
  return readdirSync(home).filter((n) => /^\.claude(-[\w-]+)?$/.test(n) && existsSync(join(home, n))).sort()
    .filter((n) => read(n === '.claude' ? join(home, '.claude.json') : join(home, n, '.claude.json')).oauthAccount)
    .map((n) => ({ id: n, name: n.slice(1), signedIn: signedIn.get(n), defaultModel: read(join(home, n, 'settings.json')).model ?? '' }));
}

/** Environment for an agent that uses this account. Unchanged for the shell's own account. */
export function envFor(account, env = process.env, home = homedir()) {
  if (!account || account === current(env, home)) return { ...env };
  const { CLAUDE_CONFIG_DIR, CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ...rest } = env; // these would override the choice
  return account === '.claude' ? rest : { ...rest, CLAUDE_CONFIG_DIR: join(home, account) };
}
