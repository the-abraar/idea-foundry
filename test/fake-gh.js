#!/usr/bin/env node
// Stands in for GitHub's `gh`: "repositories" are bare ones in the folder KITCHEN_HUB. Used by the tests and by demo mode.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const hub = process.env.KITCHEN_HUB, ME = 'demo-cook', args = process.argv.slice(2), line = args.join(' ');
const at = (name) => join(hub, `${name}.git`), fail = (m) => { console.error(m); process.exit(1); };
if (line.startsWith('api user')) console.log(ME);
else if (line.startsWith('repo create')) {
  if (!args.includes('--private')) fail('only private repositories, please');
  if (existsSync(at(`${ME}/${args[2]}`))) fail('GraphQL: Name already exists on this account (createRepository)');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', at(`${ME}/${args[2]}`)]);
} else if (line.startsWith('repo view')) console.log(JSON.stringify({ nameWithOwner: args[2], isPrivate: !process.env.FAKE_GH_PUBLIC }));
else {
  const [, name, what, user] = line.match(/repos\/([^/ ]+\/[^/ ]+)\/(\w+)\/?(\S*)/) ?? fail(`unknown: ${line}`), file = join(at(name), 'invited');
  if (args.includes('PUT')) appendFileSync(file, `${user}\n`);
  else if (what === 'collaborators') console.log(ME);
  else if (existsSync(file)) console.log(readFileSync(file, 'utf8').trim());
}
