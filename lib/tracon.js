// Optional: TRACON (https://github.com/the-abraar/TRACON) watches Claude sessions. When it runs, it supplies live token counts,
// the execution DAG and handover briefs. Only its read-only GET routes are used, and everything works without it.
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

const base = () => process.env.TRACON_URL || 'http://127.0.0.1:4040';
let child = null;

async function get(path) {
  try {
    const res = await fetch(base() + path, { signal: AbortSignal.timeout(2000) });
    return res.ok ? await res.json() : null;
  } catch { return null; } // not running
}

function onPath() {
  return (process.env.PATH ?? '').split(delimiter).some((dir) => {
    try { accessSync(join(dir, 'tracon'), constants.X_OK); return true; } catch { return false; }
  });
}

/** TRACON names a session CL-<PROFILE>-<first 4 characters of the session id>; the folder rules out a chance match. */
const isFlight = (f, repo, session) => f.cwd === repo && f.flightCallsign.toLowerCase().endsWith(`-${session.slice(0, 4)}`);
const findFlight = (snapshot, repo, session) => session && snapshot?.flights?.find((f) => isFlight(f, repo, session));

export async function overview() {
  const s = await get('/api/flights');
  const running = Array.isArray(s?.flights);
  return {
    installed: running || onPath(), running, url: base(), accounts: s?.accounts ?? [],
    flights: running ? s.flights.map((f) => ({
      callsign: f.flightCallsign, state: f.flightState, cwd: f.cwd, tokens: f.fuelMetrics.totalTokens, perMinute: f.fuelMetrics.burnRatePerMin,
      cost: f.fuelMetrics.costUsd, subagents: f.subagents.length, doing: f.activeTool && `${f.activeTool.name} ${f.activeTool.targetFile ?? f.activeTool.details ?? ''}`.slice(0, 160),
      collision: f.collisionWarning,
    })) : [],
  };
}

export async function tokens(repo, session) {
  return findFlight(await get('/api/flights'), repo, session)?.fuelMetrics.totalTokens;
}

export const trace = async (callsign) => (await get(`/api/trace?flight=${encodeURIComponent(callsign)}`))?.nodes ?? null;
export const handover = async (callsign) => (await get(`/api/handover?flight=${encodeURIComponent(callsign)}`))?.brief ?? null;

/** What an agent that did not finish had been doing, for the agent that takes over. */
export async function handoverFor(repo, session) {
  const flight = findFlight(await get('/api/flights'), repo, session);
  return flight ? handover(flight.flightCallsign) : null;
}

export function start() {
  if (child) return;
  child = spawn('tracon', ['start', '--no-open'], { stdio: 'ignore' });
  child.on('error', (e) => { console.error(`TRACON did not start: ${e.message}`); child = null; });
  child.on('exit', () => { child = null; });
}
/** Stops TRACON only if this dashboard started it. */
export const stop = () => child?.kill();
