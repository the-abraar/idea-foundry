// Optional: a shared idea has its own private GitHub repository. Only this server talks to it, never an agent. The idea's
// repository has no named remote on purpose: an agent that tries to push has no address to push to.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { git, head } from './git.js';

const exec = promisify(execFile);
export const STALE = 2 * 3_600_000; // a flag without a sign of life for this long is free
const RENEW = 10 * 60_000;
const ACCESS = ['-c', 'credential.https://github.com.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential', '-c', 'core.hooksPath=/dev/null'];

async function run(file, args, { input, ...options } = {}) {
  const p = exec(file, args, { maxBuffer: 32 << 20, ...options });
  if (input !== undefined) p.child.stdin.end(input);
  try { return (await p).stdout.trim(); } catch (e) { throw new Error((e.stderr || e.message).trim().slice(0, 600)); }
}
const remote = (cwd, ...args) => run('git', [...ACCESS, ...args], { cwd, timeout: 10 * 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
const gh = (...args) => run(process.env.GH_BIN || 'gh', args, { timeout: 60_000 });
const rev = (repo, ref) => git(repo, 'rev-parse', '-q', '--verify', `${ref}^{commit}`).then((s) => s.trim(), () => null);

// ---- GitHub ----
/** "owner/name" from a name or a github.com address, or null. */
export const repoName = (s) => String(s).trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '').match(/^\w[\w-]*\/\w[\w.-]*$/)?.[0] ?? null;
export const urlOf = (name) => (process.env.KITCHEN_HUB ? join(process.env.KITCHEN_HUB, `${name}.git`) : `https://github.com/${name}.git`); // KITCHEN_HUB: a folder that stands in for GitHub
export const login = () => gh('api', 'user', '--jq', '.login').catch(() => null);

export async function createRepo(name) {
  await gh('repo', 'create', name, '--private');
  const made = JSON.parse(await gh('repo', 'view', `${await login()}/${name}`, '--json', 'nameWithOwner,isPrivate'));
  if (made.isPrivate !== true) throw new Error(`${made.nameWithOwner} is not private, so nothing was sent to it.`);
  return made.nameWithOwner;
}
export const invite = (name, user) => gh('api', '-X', 'PUT', `repos/${name}/collaborators/${user}`, '-f', 'permission=push');
export async function people(name) {
  const lines = (path, jq) => gh('api', `repos/${name}/${path}`, '--jq', jq).then((s) => s.split('\n').filter(Boolean), () => []);
  const [members, invited] = await Promise.all([lines('collaborators', '.[].login'), lines('invitations', '.[].invitee.login')]);
  return { members, invited };
}

/** What the others will see, to be shown before anything is sent. */
export async function preview(repo) {
  const [files, authors, commits, paths] = await Promise.all([
    git(repo, 'ls-files'), git(repo, 'log', '--format=%an <%ae>'), git(repo, 'rev-list', '--count', 'HEAD'),
    git(repo, 'grep', '-lIF', '-e', homedir()).catch(() => ''), // exits 1 when nothing is found
  ]);
  const lines = (s) => s.split('\n').filter(Boolean);
  return { files: lines(files).length, commits: Number(commits), authors: [...new Set(lines(authors))], homePaths: lines(paths) };
}

// ---- main ----
export const THEIRS = 'refs/kitchen/main';
const FLAG = 'refs/kitchen/flag';
export const fetch = (repo, url) => remote(repo, 'fetch', '-q', '--no-tags', url, '+refs/heads/*:refs/kitchen/*');
export const push = (repo, url, ...refs) => remote(repo, 'push', '-q', url, ...refs); // never with force
export async function clone(url, dir) {
  await remote(undefined, 'clone', '-q', '--branch', 'main', '--', url, dir);
  await git(dir, 'remote', 'remove', 'origin');
}

/** same, ahead (push), behind (pull) or diverged, from the last fetch. */
export async function relation(repo) {
  const mine = await head(repo), theirs = await rev(repo, THEIRS);
  const inside = (a, b) => git(repo, 'merge-base', '--is-ancestor', a, b).then(() => true, () => false);
  if (mine === theirs) return 'same';
  if (!theirs || await inside(theirs, mine)) return 'ahead';
  return await inside(mine, theirs) ? 'behind' : 'diverged';
}

// ---- the flag: FLAG.md on its own branch. Each change is a commit on top of the last one, and Git accepts only one of two
// pushes made from the same commit, so two kitchens cannot both take it.
export async function readFlag(repo) {
  const commit = await rev(repo, FLAG);
  if (!commit) return { cooking: false, commit: null };
  const text = await git(repo, 'show', `${commit}:FLAG.md`), line = (name) => text.match(new RegExp(`^- \\*\\*${name}:\\*\\* (.*)$`, 'm'))?.[1] ?? '';
  return { cooking: line('Status') === 'cooking', who: line('Who'), kitchen: line('Kitchen'), since: Date.parse(line('Since')), seen: Date.parse(line('Last sign of life')), commit };
}

export const isStale = (flag, now = Date.now()) => !(Math.abs(now - flag.seen) < STALE); // abs: a clock that is far ahead must not hold it for ever

async function writeFlag(repo, url, parent, { cooking, who, kitchen, since }) {
  const at = (t) => new Date(t).toISOString();
  const text = `# Flag\n\n- **Status:** ${cooking ? 'cooking' : 'free'}\n- **Who:** ${who}\n- **Kitchen:** ${kitchen}\n- **Since:** ${at(since)}\n- **Last sign of life:** ${at(Date.now())}\n\nWritten by Idea Kitchen. Without a sign of life for 2 hours, anyone may take it.\n`;
  const blob = await run('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: text });
  const tree = await run('git', ['mktree'], { cwd: repo, input: `100644 blob ${blob}\tFLAG.md\n` });
  // The random part keeps two kitchens from making the very same commit, which Git would accept twice.
  const commit = await run('git', ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `flag: ${who} ${cooking ? 'is cooking' : 'is done'} (${randomBytes(4).toString('hex')})`], { cwd: repo });
  await push(repo, url, `${commit}:refs/heads/flag`);
  await git(repo, 'update-ref', FLAG, commit);
}

/** Take or keep the flag. Resolves to { ok, flag }; ok is false when someone else is cooking. Also fetches the newest work. */
export async function takeFlag(repo, url, me) {
  await fetch(repo, url);
  const flag = await readFlag(repo), mine = flag.cooking && flag.kitchen === me.kitchen;
  if (flag.cooking && !mine && !isStale(flag)) return { ok: false, flag };
  if (mine && Date.now() - flag.seen < RENEW) return { ok: true, flag };
  try {
    await writeFlag(repo, url, flag.commit, { ...me, cooking: true, since: mine ? flag.since : Date.now() });
  } catch (e) {
    await fetch(repo, url);
    if ((await readFlag(repo)).commit === flag.commit) throw e; // nobody was faster: the push itself does not work
    return takeFlag(repo, url, me);
  }
  return { ok: true, flag: await readFlag(repo) };
}

export async function freeFlag(repo, url, me) {
  await fetch(repo, url);
  const flag = await readFlag(repo);
  if (flag.cooking && flag.kitchen === me.kitchen) await writeFlag(repo, url, flag.commit, { ...me, cooking: false, since: Date.now() });
}
