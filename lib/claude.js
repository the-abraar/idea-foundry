import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envFor } from './accounts.js';

const HOOKS = fileURLToPath(new URL('../hooks', import.meta.url));
const TIMEOUT = 90 * 60_000;
const MAX_USD = 25; // runaway guard for one agent, not a target

// `--disallowedTools "Bash(git push *)"` did not stop a push here (a user-level hook rewrites the command
// before the rule matches), so agents get no git push, GitHub login or npm token through the environment.
const agentEnv = (account) => ({
  ...envFor(account),
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: HOOKS,
  GH_CONFIG_DIR: '/var/empty', GH_TOKEN: '', GITHUB_TOKEN: '', NPM_CONFIG_USERCONFIG: '/dev/null',
});

const live = new Set();
const killGroup = (child) => { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } };
export const killAll = () => live.forEach(killGroup);

function describe(block) {
  if (block.type === 'text') return block.text.trim();
  if (block.type !== 'tool_use' || block.name === 'StructuredOutput') return '';
  const i = block.input ?? {};
  const what = i.description ?? i.file_path ?? i.query ?? i.command ?? i.skill ?? '';
  return `› ${block.name} ${String(what).split('\n')[0].slice(0, 160)}`;
}

/** Run one headless agent. Resolves to { ok, output, error, cost, limited }; never rejects. */
export function runClaude({ cwd, prompt, schema, account, model, effort, tools, maxUsd = MAX_USD, timeout = TIMEOUT, logFile, onUsage, onSession, onNote = () => {}, signal }) {
  return new Promise((resolve) => {
    mkdirSync(dirname(logFile), { recursive: true });
    const note = (s) => { if (s) { appendFileSync(logFile, `${s}\n`); onNote(s); } };
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto',
      '--permission-prompts', 'none', '--strict-mcp-config', '--max-budget-usd', String(maxUsd),
      '--disallowedTools', 'AskUserQuestion', '--json-schema', JSON.stringify(schema), ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), ...(tools ? ['--tools', tools] : [])];
    const child = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd, env: agentEnv(account), detached: true });
    live.add(child);
    const stop = () => killGroup(child);
    const timer = setTimeout(() => { note('Timed out.'); stop(); }, timeout);
    signal.addEventListener('abort', stop, { once: true });

    let buffer = '', stderr = '', result, limited = false, settled = false;
    const onLine = (line) => {
      let e;
      try { e = JSON.parse(line); } catch { return; }
      if (e.subtype === 'init') onSession(e.session_id, e.model);
      if (e.type === 'assistant' && !e.parent_tool_use_id) e.message.content.forEach((b) => note(describe(b)));
      if (e.type === 'rate_limit_event') {
        limited = e.rate_limit_info?.status === 'rejected';
        onUsage(e.rate_limit_info);
      }
      if (e.type === 'result') result = e;
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      killGroup(child); // dev servers the agent left running
      live.delete(child);
      const ok = !error && result && !result.is_error && result.structured_output;
      resolve({
        ok: Boolean(ok),
        output: result?.structured_output,
        cost: result?.total_cost_usd ?? 0,
        limited: !ok && (limited || result?.api_error_status === 429),
        error: ok ? null : String(error ?? (result && (result.result || result.subtype)) ?? (stderr.trim() || 'The agent exited without a result.')).slice(0, 600),
      });
    };
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = (buffer + d).split('\n');
      buffer = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.on('error', (e) => finish(e.message));
    child.on('close', () => { onLine(buffer); finish(); });
    child.stdin.on('error', () => {}); // the child died before reading; 'close' reports it
    child.stdin.end(prompt);
  });
}
