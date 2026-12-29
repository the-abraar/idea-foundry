import { splitIdeas } from './split.js';
import { esc, markdown } from './markdown.js';
import { dag } from './dag.js';
import { kitchenLine, timeLeft, WINDOWS } from './words.js';

const $ = (id) => document.getElementById(id);
const STAGES = [['forge', 'ProposalForge'], ['evidence', 'Evidence'], ['business', 'Business case'], ['pm', 'Product manager'], ['build', 'Build'], ['test', 'QA and UX'], ['decision', 'Decision']];
const STATUS = { preparing: 'Preparing', queued: 'Queued', running: 'Running', done: 'Finished', stopped: 'Stopped', failed: 'Failed', no_survivor: 'No proposal survived' };
const OUTCOME = { gtm: ['done', 'Go to market'], needs_work: ['warn', 'Needs work'], kill: ['bad', 'Do not go on'], not_viable: ['bad', 'Not viable'] };
const ICON = { done: '✓', warn: '!', bad: '×', running: '', wait: '', idle: '–' };

let S = null;
let view = null; // { id, tab, pick }
let section = 'ideas', T = { flights: [] }, flight = null, nodes = null; // TRACON: overview, chosen session, its DAG
const MODELS = [['claude-fable-5-2', 'Fable 5.2'], ['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-haiku-5-5', 'Haiku 5.5']];
const OTHER = 'other';
const modelName = (id) => MODELS.find(([m]) => m === id)?.[1] ?? id;
const accountName = (id) => S.accounts.find((a) => a.id === id)?.name ?? id.replace(/^\./, '');
const ranOn = (s) => (s.account ? `${s.model ? modelName(s.model) : 'default model'} on ${accountName(s.account)}` : '');
const day = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const minutes = (s) => (s.startedAt ? `${Math.max(1, Math.round(((s.status === 'running' ? S.now : s.endedAt ?? s.startedAt) - s.startedAt) / 60000))} min` : '');
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const icon = (kind) => `<span class="icon ${kind}" aria-hidden="true">${ICON[kind]}</span>`;
const cell = (kind, text, small = '') => `<div class="cell">${icon(kind)}<span>${esc(text)}${small ? `<small>${esc(small)}</small>` : ''}</span></div>`;

async function api(path, body) {
  const res = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

/** Replace HTML only when it changed, and keep keyboard focus and scroll where they were. */
function paint(el, html) {
  if (el.painted === html) return;
  const focus = el.contains(document.activeElement) ? document.activeElement.dataset.act : null;
  const scroll = [...el.querySelectorAll('.pick, .read, .dag')].map((x) => [x.scrollTop, x.scrollLeft]);
  el.painted = html;
  el.innerHTML = html;
  el.querySelectorAll('.pick, .read, .dag').forEach((x, i) => { [x.scrollTop, x.scrollLeft] = scroll[i] ?? [0, 0]; });
  if (focus) el.querySelector(`[data-act="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
}

// ---- TRACON ----
const thousands = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
const flightOf = (idea, step) => step.session && T.flights.find((f) => f.cwd === idea.path && f.callsign.toLowerCase().endsWith(`-${step.session.slice(0, 4)}`));
const used = (idea, step) => { const t = flightOf(idea, step)?.tokens ?? step.tokens; return t ? `${thousands(t)} tokens` : ''; };
const join = (...parts) => parts.filter(Boolean).join(', ');

function whose(f) {
  for (const i of S.ideas) if (i.path === f.cwd) return `${Object.values(i.steps).find((s) => flightOf(i, s) === f)?.label ?? 'Agent'} on ${i.title}`;
  return f.cwd.split('/').slice(-2).join('/');
}

function traconPage() {
  if (!T.running) return '<section><h2>TRACON</h2><p>TRACON is installed but not running. Start it to see live tokens, what each session is doing, and to give a stopped agent\'s work to the next one.</p><br><button class="primary" data-act="tracon-start">Start TRACON</button></section>';
  const quota = (w) => (w ? `${Math.round(w.pct)}%${w.resetsAt ? `<div class="muted">resets ${esc(day(Date.parse(w.resetsAt)))}</div>` : ''}` : '<span class="muted">Unknown</span>');
  const comparable = T.accounts.filter((a) => a.weekly).length > 1;
  const accounts = T.accounts.filter((a) => a.tokens || a.fiveHour || a.weekly).map((a) => `<tr><td>${esc(a.profile || 'default')}${a.nextToUse && comparable ? '<div class="muted">Most room left</div>' : ''}</td><td>${quota(a.fiveHour)}</td><td>${quota(a.weekly)}</td><td>${thousands(a.tokens)}</td><td>${a.costUsd ? `$${a.costUsd.toFixed(2)}` : ''}</td></tr>`);
  const sessions = T.flights.map((f) => `<tr class="${flight === f.callsign ? 'open' : ''}"><td>${esc(whose(f))}<div class="muted">${esc(f.callsign)}</div></td><td>${esc(f.state.replaceAll('_', ' '))}${f.collision ? `<div class="error">Editing the same file as ${esc(f.collision.conflictingFlight)}: ${esc(f.collision.sharedFile)}</div>` : ''}<div class="muted clip">${esc(f.doing)}</div></td>
    <td>${thousands(f.tokens)}<div class="muted">${f.perMinute ? `${thousands(f.perMinute)} a minute` : ''}</div></td><td>${f.cost ? `$${f.cost.toFixed(2)}` : ''}</td>
    <td><div class="actions"><button data-act="dag ${esc(f.callsign)}">Show DAG</button><button data-act="handover ${esc(f.callsign)}">Copy handover</button></div></td></tr>`);
  const head = (...h) => `<thead><tr>${h.map((x) => `<th scope="col">${x}</th>`).join('')}</tr></thead>`;
  return `<section><div class="row"><h2>Sessions</h2><a href="${esc(T.url)}" target="_blank" rel="noreferrer">Open TRACON's own deck</a></div>
    ${sessions.length ? `<div class="scroll"><table class="list">${head('Session', 'Now', 'Tokens', 'API price', 'Look closer')}<tbody>${sessions.join('')}</tbody></table></div>` : '<p class="muted">No session in the last half hour.</p>'}</section>
    ${flight ? `<section id="dag-box"><div class="row"><h2>What ${esc(flight)} did</h2><button data-act="dag-close">Close</button></div>${nodes ? `<div class="dag" tabindex="0">${dag(nodes)}</div>` : '<p class="muted">TRACON no longer has this session.</p>'}</section>` : ''}
    <section><h2>Accounts</h2><div class="scroll"><table class="list">${head('Account', '5-hour usage', '7-day usage', 'Tokens, last half hour', 'API price')}<tbody>${accounts.join('')}</tbody></table></div></section>`;
}

function nav() {
  $('nav').hidden = !T.installed;
  if (!T.installed) section = 'ideas';
  const busy = T.flights.filter((f) => !['landed', 'cruising'].includes(f.state)).length;
  const item = (id, label, small) => `<button data-act="section ${id}" ${section === id ? 'aria-current="page"' : ''}>${label}${small ? `<small>${small}</small>` : ''}</button>`;
  paint($('nav'), item('ideas', 'Ideas', `${S.ideas.filter((i) => i.status === 'running').length} running`) + item('tracon', 'TRACON', T.running ? `${busy} active` : 'not running'));
  $('ideas').hidden = section !== 'ideas';
  $('tracon').hidden = section !== 'tracon';
  if (section === 'tracon') paint($('tracon'), traconPage());
}

// ---- board ----
function stageCell(idea, proposal, stage) {
  const entries = Object.entries(idea.steps).filter(([, s]) => s.stage === stage && s.proposal === proposal?.key), steps = entries.map(([, s]) => s);
  if (!steps.length) return proposal?.outcome === 'not_viable' ? '<span class="muted">Skipped</span>' : `${icon('wait')}<span class="sr">Not started</span>`;
  const last = steps.at(-1), r = last.result;
  if (last.status === 'running') return cell('running', last.label, S.blockedBy ? 'waiting' : join(kitchenLine(entries.at(-1)[0], last), minutes(last), used(idea, last)));
  if (last.status !== 'done') return cell('bad', last.label, last.status);
  const label = {
    forge: () => { const v = steps.findLast((s) => s.result?.proposals)?.result; return v ? [idea.selected ? 'done' : 'wait', idea.selected ? `${idea.proposals.length} kept of ${v.proposals.length}` : last.label, count(steps.length, 'agent')] : ['wait', last.label]; },
    evidence: () => [r.wrong ? 'warn' : 'done', 'confirmed' in r ? `${count(r.confirmed, 'claim')} confirmed` : last.label, r.wrong ? `${r.wrong} corrected` : ''],
    business: () => [{ yes: 'done', conditional: 'warn', no: 'bad' }[r.viable], { yes: 'Viable', conditional: 'Viable if…', no: 'Not viable' }[r.viable], r.price],
    pm: () => [steps.length === 3 ? 'done' : 'wait', steps.length === 3 ? `${count(proposal.tasks ?? r.tasks?.length, 'task')} planned` : last.label],
    build: () => { const n = steps.filter((s) => /^Coder \d/.test(s.label)).length, f = steps.length - n; return [r.checks_pass ? (n === proposal.tasks ? 'done' : 'wait') : 'warn', `${n} of ${proposal.tasks} tasks`, f ? count(f, 'fix round') : '']; },
    test: () => { const q = steps.findLast((s) => s.result?.verdict)?.result, u = steps.findLast((s) => 'score' in (s.result ?? {}))?.result; return [q.verdict === 'pass' && u?.score >= 7 ? 'done' : 'warn', `QA ${q.verdict}, ${q.passed} of ${q.passed + q.failed + q.not_run}`, u ? `Usability ${u.score} of 10` : '']; },
    decision: () => [OUTCOME[r.decision][0], OUTCOME[r.decision][1], `${Math.round(r.score)} of 100`],
  }[stage]();
  return cell(...label);
}

function board() {
  if (!S.ideas.length) return '<p class="empty">Nothing here yet. Paste an idea above. It gets its own git repository, and the raw text is the first commit.</p>';
  const rows = S.ideas.map((i) => {
    const cost = Object.values(i.steps).reduce((a, s) => a + (s.cost ?? 0), 0);
    const meta = `${STATUS[i.status]}${cost ? `, about $${cost.toFixed(2)} at API prices` : ''}`;
    return `<tr class="${view?.id === i.id ? 'open' : ''}"><td><button class="link" data-act="open ${esc(i.id)}">${esc(i.title)}</button><div class="muted">${esc(meta)}</div></td><td>${stageCell(i, null, 'forge')}</td><td colspan="6"></td></tr>${
      i.proposals.map((p, n) => `<tr class="sub"><td>${n + 1}. ${esc(p.title)}<div class="muted">${esc(p.one_line)}</div></td><td></td>${STAGES.slice(1).map(([s]) => `<td>${stageCell(i, p, s)}</td>`).join('')}</tr>`).join('')}`;
  });
  return `<table><thead><tr><th scope="col">Idea and ranked proposals</th>${STAGES.map(([, l]) => `<th scope="col">${l}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

// ---- detail ----
let loaded = {}; // files, commits, text for the open idea
function detail(i) {
  const active = ['running', 'queued'].includes(i.status);
  const verdicts = i.proposals.filter((p) => p.outcome || p.error).map((p) => {
    const d = Object.entries(i.steps).findLast(([k]) => k.startsWith(`${p.key}.decide`))?.[1].result, b = i.steps[`${p.key}.business`]?.result;
    const [kind, words] = p.error ? ['bad', 'Failed'] : OUTCOME[p.outcome];
    const act = p.outcome === 'not_viable' ? `<button data-act="override ${p.key}" ${active ? 'disabled' : ''}>Build it anyway</button>`
      : p.outcome === 'needs_work' ? `<button data-act="again ${p.key}" ${active ? 'disabled' : ''}>Run another fix and test round</button>` : '';
    return `<li>${cell(kind, `${p.title}: ${words}`, p.error ?? d?.reason ?? b?.reason)}<div class="actions">${d ? `<button data-act="file ${esc(p.dir)}/HANDOFF.md">Read the handoff</button>` : b ? `<button data-act="file ${esc(p.dir)}/HORMOZIFY.md">Read the business case</button>` : ''}${act}</div></li>`;
  });
  const tab = (id, label) => `<button role="tab" aria-selected="${view.tab === id}" data-act="tab ${id}">${label}</button>`;
  return `<div class="detail-top"><div class="row"><h2 id="detail-h">${esc(i.title)}</h2><div class="actions">
    ${active ? '<button data-act="stop">Stop</button>' : ['stopped', 'failed'].includes(i.status) ? '<button class="primary" data-act="resume">Resume from the last finished step</button>' : ''}
    <button data-act="close">Close</button></div></div>
    <p class="muted">${esc(STATUS[i.status])}. Repository: <code>${esc(i.path)}</code></p>
    ${i.error ? `<p class="error">${esc(i.error)}</p>` : ''}${verdicts.length ? `<ul class="verdicts">${verdicts.join('')}</ul>` : ''}
    <div class="tabs" role="tablist" aria-label="What to show">${tab('steps', 'Agents')}${tab('files', 'Files')}${tab('commits', 'Commits')}</div></div>${body(i)}`;
}

function body(i) {
  if (view.tab === 'commits') return `<div class="scroll"><table class="commits"><tbody>${(loaded.commits ?? []).map((c) => `<tr><td><code>${c.hash}</code></td><td class="nowrap">${day(c.time)}</td><td>${esc(c.subject)}</td></tr>`).join('')}</tbody></table></div>`;
  if (view.tab === 'files') {
    let folder = null;
    const files = (loaded.files ?? []).map((f) => {
      const cut = f.lastIndexOf('/') + 1, head = f.slice(0, cut) === folder ? '' : `<h3>${esc(f.slice(0, cut) || 'Top folder')}</h3>`;
      folder = f.slice(0, cut);
      return `${head}<button data-act="file ${esc(f)}" aria-current="${view.pick === f}">${esc(f.slice(cut))}</button>`;
    });
    const text = loaded.text ?? '';
    return `<div class="split"><div class="pick">${files.join('')}</div><div class="read" tabindex="0">${!view.pick ? '<p class="muted">Choose a file.</p>' : view.pick.endsWith('.md') ? `<article class="doc">${markdown(text)}</article>` : `<pre>${esc(text)}</pre>`}</div></div>`;
  }
  const steps = Object.entries(i.steps).map(([k, s]) => {
    const p = i.proposals.find((x) => x.key === s.proposal);
    const kind = { running: 'running', done: 'done' }[s.status] ?? 'bad';
    return `<button data-act="step ${esc(k)}" aria-current="${view.pick === k}">${cell(kind, s.label, join(p?.title, ranOn(s), minutes(s), used(i, s), s.commits?.length ? count(s.commits.length, 'commit') : ''))}</button>`;
  });
  const s = i.steps[view.pick], f = s && flightOf(i, s);
  return `<div class="split"><div class="pick">${steps.join('') || '<p class="muted">No agent has started.</p>'}</div><div class="read" tabindex="0">${s ? `${s.result?.summary ? `<p>${esc(s.result.summary)}</p><br>` : ''}${s.error ? `<p class="error">${esc(s.error)}</p><br>` : ''}${f ? `<p><button data-act="dag ${esc(f.callsign)}">Show its DAG</button></p><br>` : ''}<pre>${esc(loaded.text)}</pre>` : '<p class="muted">Choose an agent to see its work.</p>'}</div></div>`;
}

async function loadDetail() {
  if (!view) return;
  const { id, tab, pick } = view, base = `ideas/${encodeURIComponent(id)}`;
  const next = {};
  if (tab === 'commits') next.commits = await api(`${base}/commits`);
  if (tab === 'files') {
    next.files = await api(`${base}/files`);
    if (pick) next.text = (await api(`${base}/file?path=${encodeURIComponent(pick)}`)).text;
  }
  if (tab === 'steps' && pick) next.text = (await api(`${base}/log?step=${encodeURIComponent(pick)}`)).text;
  if (view?.id === id && view.tab === tab && view.pick === pick) loaded = next;
}

// ---- header and loop ----
function header() {
  const running = S.ideas.flatMap((i) => Object.entries(i.steps).filter(([, s]) => s.status === 'running')
    .map(([k, s]) => `<span aria-hidden="true">${esc(kitchenLine(k, s))}: </span>${esc(`${STAGES.find(([id]) => id === s.stage)?.[1] ?? 'Merge'} (${s.label})`)} on ${esc(i.title)}${s.account ? `, using ${esc(ranOn(s))}` : ''}`));
  const queued = S.ideas.filter((i) => i.status === 'queued').length;
  const wait = S.blockedBy && `Waiting for your usage window. Continues ${day(S.blockedBy.resetsAt)}.`;
  const now = S.settings.paused ? `Paused.${running.length ? ` Finishing: ${running.join('; ')}.` : ''}` : running.length ? running.join('; ') : wait || 'Idle';
  paint($('now'), now + (queued ? ` (${queued} queued)` : ''));
  $('pause').textContent = S.settings.paused ? 'Continue' : 'Pause';
  paint($('usage'), Object.entries(WINDOWS).filter(([k]) => S.usage[k]).map(([k, { name }]) => {
    const w = S.usage[k], used = w.resetsAt > S.now ? Math.round(w.used) : 0;
    return `<label>${name}: ${used}%<span>${timeLeft(k, w.resetsAt, S.now)}</span><meter min="0" max="100" high="${S.settings.stopAtUsage}" value="${used}"></meter></label>`;
  }).join(''));
  const { account, model } = S.settings, mine = S.accounts.find((a) => a.id === account);
  const option = ([id, label, off]) => `<option value="${esc(id)}" ${off ? 'disabled' : ''}>${esc(label)}</option>`;
  paint($('settings').elements.account, (mine ? S.accounts : [{ id: account, name: accountName(account) }, ...S.accounts]).map((a) => option([a.id, a.signedIn === false ? `${a.name} (signed out)` : a.name, a.signedIn === false])).join(''));
  const known = !model || MODELS.some(([id]) => id === model);
  paint($('settings').elements.model, [['', `Account default${mine?.defaultModel ? ` (${mine.defaultModel})` : ''}`], ...MODELS, ...(known ? [] : [[model, model]]), [OTHER, 'Another model ID…']].map(option).join(''));
  for (const el of $('settings').elements) if (el !== document.activeElement) el.value = S.settings[el.name];
  $('parallel-row').hidden = S.settings.mode !== 'parallel';
}

function render() {
  nav();
  header();
  paint($('board'), board());
  const idea = view && S.ideas.find((i) => i.id === view.id);
  $('detail').hidden = !idea;
  if (idea) paint($('detail'), detail(idea));
}

async function refresh() {
  try {
    const before = S?.started;
    [S, T] = await Promise.all([api('state'), api('tracon')]);
    if (before && before !== S.started && !$('text').value) return location.reload(); // the server was updated
    nodes = flight && section === 'tracon' ? await api(`tracon/${encodeURIComponent(flight)}/trace`).then((r) => r.nodes, () => null) : null;
    await loadDetail();
    render();
  } catch (e) { $('now').textContent = `Lost contact with the server: ${e.message}`; }
}
async function loop() { await refresh(); setTimeout(loop, 2000); }

document.addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  const cut = act.indexOf(' '), verb = cut < 0 ? act : act.slice(0, cut), arg = cut < 0 ? '' : act.slice(cut + 1);
  try {
    if (verb === 'open') {
      const idea = S.ideas.find((i) => i.id === arg);
      view = { id: arg, tab: 'steps', pick: Object.keys(idea.steps).at(-1) };
    } else if (verb === 'close') view = null;
    else if (verb === 'tab') view = { ...view, tab: arg, pick: null };
    else if (verb === 'step') view = { ...view, pick: arg };
    else if (verb === 'file') view = { ...view, tab: 'files', pick: arg };
    else if (verb === 'section') section = arg;
    else if (verb === 'dag') { section = 'tracon'; flight = arg; }
    else if (verb === 'dag-close') flight = null;
    else if (verb === 'handover') { await navigator.clipboard.writeText((await api(`tracon/${encodeURIComponent(arg)}/handover`)).brief); e.target.textContent = 'Copied'; }
    else if (verb === 'tracon-start') { await api('tracon/start', {}); e.target.textContent = 'Starting…'; }
    else await api(`ideas/${encodeURIComponent(view.id)}/${verb}`, { proposal: arg });
  } catch (err) { alert(err.message); }
  await refresh();
  if (verb === 'dag') $('dag-box')?.scrollIntoView({ behavior: 'smooth' });
  if (verb === 'open') $('detail').scrollIntoView({ behavior: 'smooth' });
});

const ideasInBox = () => { const t = $('text').value.trim(); return $('single').checked ? (t ? [t] : []) : splitIdeas(t); };
function preview() {
  const ideas = ideasInBox();
  $('go').disabled = !ideas.length;
  $('go').textContent = ideas.length > 1 ? `Start ${ideas.length} ideas` : 'Start';
  $('preview').innerHTML = ideas.length > 1 ? ideas.map((i) => `<li>${esc(i.split('\n')[0])}</li>`).join('') : '';
}
$('text').addEventListener('input', preview);
$('single').addEventListener('change', preview);
$('drop').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('go').disabled = true;
  $('drop-error').textContent = '';
  try { await api('ideas', { ideas: ideasInBox() }); $('text').value = ''; } catch (err) { $('drop-error').textContent = err.message; }
  preview();
  refresh();
});
$('settings').addEventListener('change', async (e) => {
  const { name, type } = e.target;
  let { value } = e.target;
  if (name === 'model' && value === OTHER) value = prompt('Exact model ID, as Claude Code expects it:', S.settings.model)?.trim() ?? S.settings.model;
  try { S = await api('settings', { [name]: type === 'number' ? Number(value) : value }); } catch (err) { alert(err.message); }
  e.target.blur();
  render();
});
$('settings').addEventListener('submit', (e) => e.preventDefault());
$('pause').addEventListener('click', async () => { S = await api('settings', { paused: !S.settings.paused }); render(); });
loop();
