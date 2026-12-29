import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export async function git(cwd, ...args) {
  const { stdout } = await exec('git', ['--literal-pathspecs', ...args], { cwd, maxBuffer: 32 << 20 });
  return stdout;
}

export const head = async (repo) => (await git(repo, 'rev-parse', 'HEAD')).trim();

export async function commitFile(repo, file, message) {
  await git(repo, 'add', '-A', '--', file);
  await git(repo, 'commit', '-qm', message, '--', file);
}

/** Commit everything an agent left behind: one commit per file, or a single commit when there are many. */
export async function commitChanges(repo, prefix) {
  await git(repo, 'reset', '-q');
  const out = await git(repo, 'status', '--porcelain', '-z', '-uall', '--no-renames');
  const files = out.split('\0').filter(Boolean).map((l) => l.slice(3));
  const nested = files.find((f) => f.endsWith('/'));
  if (nested) throw new Error(`${nested} is its own git repository, so its files would be lost from this one. Remove its .git folder.`);
  const trailer = '\n\nCo-Authored-By: Claude <noreply@anthropic.com>';
  if (files.length > 12) {
    await git(repo, 'add', '-A');
    await git(repo, 'commit', '-qm', `${prefix}: ${files.length} files${trailer}`);
  } else {
    for (const f of files) await commitFile(repo, f, `${prefix}: ${f}${trailer}`);
  }
}

export async function log(repo, range) {
  const out = await git(repo, 'log', '--format=%h%x09%ct%x09%s', ...(range ? [range] : []));
  return out.split('\n').filter(Boolean).map((l) => {
    const [hash, time, ...subject] = l.split('\t');
    return { hash, time: time * 1000, subject: subject.join('\t') };
  });
}

export const listFiles = async (repo) => (await git(repo, 'ls-files', '-z')).split('\0').filter(Boolean);
