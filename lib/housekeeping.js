// The notes for people in a shared idea: what agents can still do, what only a person can do, and what was done.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitFile } from './git.js';

const START = {
  'README.md': `# Housekeeping

| File | What | Who writes |
|---|---|---|
| FLAG.md, on the branch \`flag\` | Who is cooking now. Idea Kitchen takes it before the first agent and frees it afterwards | Idea Kitchen |
| [AGENT_WORKS.md](AGENT_WORKS.md) | What agents can still do | Idea Kitchen adds, anyone ticks |
| [OWNER_WORKS.md](OWNER_WORKS.md) | What only a person can do | Idea Kitchen adds, people tick |
| [LOG.md](LOG.md) | What was done, newest first | Idea Kitchen, at the end of a run |

Progress is in \`.kitchen/state.json\`. To go on with this idea, join it in your own Idea Kitchen and press Resume. Branches named \`kept/...\` are
the originals of versions that were merged.
`,
  'AGENT_WORKS.md': '# Agent works\n\nThe pipeline knows its own next step. These are the extra things its last agent found.\n',
  'OWNER_WORKS.md': '# Only a person can do these\n',
  'LOG.md': '# Log\n',
};

const line = (s) => String(s).replace(/\s+/g, ' ').trim();
const read = (repo, name) => readFileSync(join(repo, 'housekeeping', name), 'utf8');
async function put(repo, name, text, message) {
  writeFileSync(join(repo, 'housekeeping', name), text);
  await commitFile(repo, `housekeeping/${name}`, message);
}

export async function start(repo) {
  mkdirSync(join(repo, 'housekeeping'), { recursive: true });
  for (const [name, text] of Object.entries(START)) if (!existsSync(join(repo, 'housekeeping', name))) await put(repo, name, text, `housekeeping: ${name}`);
}

/** Add what these finished steps did and left open. */
export async function record(repo, who, steps) {
  if (!steps.length) return;
  await start(repo); // someone may have deleted a file
  const entry = `- ${new Date().toISOString().slice(0, 10)}, ${line(who)}: ${steps.map((s) => line(s.label)).join('; ')}\n`;
  await put(repo, 'LOG.md', read(repo, 'LOG.md').replace(/^(# .*\n+)?/, (title) => `${title.trimEnd() || '# Log'}\n\n${entry}`), 'housekeeping: log');
  for (const [name, field] of [['AGENT_WORKS.md', 'agents_can_fix'], ['OWNER_WORKS.md', 'owner_must_do']]) {
    const old = read(repo, name), items = steps.flatMap((s) => s.result[field] ?? []).map(line).filter((t) => t && !old.includes(t));
    if (items.length) await put(repo, name, `${old.trimEnd()}\n\n${[...new Set(items)].map((t) => `- [ ] ${t}`).join('\n')}\n`, `housekeeping: ${name}`);
  }
}
