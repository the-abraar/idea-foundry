import { splitIdeas } from './split.js';
import { esc, markdown } from './markdown.js';
import { dag } from './dag.js';
import * as hk from './housekeeping.js';
import { kitchenLine, MODELS, timeLeft, WINDOWS } from './words.js';

const $ = (id) => document.getElementById(id);
const STAGES = [['forge', 'Research'], ['evidence', 'Evidence'], ['business', 'Business case'], ['pm', 'Product plan'], ['build', 'Build'], ['test', 'QA and UX'], ['decision', 'Decision']];
const STATUS = { preparing: 'Preparing', queued: 'Queued', running: 'Running', waiting: 'Waiting for your answer', done: 'Finished', stopped: 'Stopped', failed: 'Failed', no_survivor: 'No proposal survived' };
const OUTCOME = { gtm: ['done', 'Go to market'], needs_work: ['warn', 'Needs work'], kill: ['bad', 'Do not go on'], not_viable: ['bad', 'Not viable'], dropped: ['idle', 'Dropped by the PM'] };
const ICON = { done: '✓', warn: '!', bad: '×', running: '', wait: '', idle: '–' };

let S = null;
let view = null; // { id, tab, pick }
let section = 'ideas', T = { flights: [] }, flight = null, nodes = null; // TRACON: overview, chosen session, its DAG
let desk = { id: null, filter: 'all', raw: {} }; // Housekeeping: the chosen idea, which decisions to show, raw texts
const OTHER = 'other';
const modelName = (id) => MODELS.find(([m]) => m === id)?.[1] ?? id;
const accountName = (id) => S.accounts.find((a) => a.id === id)?.name ?? id.replace(/^\./, '');
const ranOn = (s) => (s.account ? `${s.model ? modelName(s.model) : 'default model'}${s.effort ? `, ${s.effort} effort,` : ''} on ${accountName(s.account)}` : '');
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
  const scroll = [...el.querySelectorAll('.pick, .read, .dag, .log')].map((x) => [x.scrollTop, x.scrollLeft]);
  const open = [...el.querySelectorAll('details[data-key][open]')].map((x) => x.dataset.key);
  const typed = [...el.querySelectorAll('input[name]')].map((x) => [x.name, x.type === 'checkbox' ? 'checked' : 'value', x.type === 'checkbox' ? x.checked : x.value, x === document.activeElement]);
  el.painted = html;
  el.innerHTML = html;
  for (const key of open) { const x = el.querySelector(`details[data-key="${key}"]`); if (x) x.open = true; }
  for (const [name, prop, value, active] of typed) { const x = el.querySelector(`input[name="${name}"]`); if (x) { x[prop] = value; if (active) x.focus({ preventScroll: true }); } }
  el.querySelectorAll('.pick, .read, .dag, .log').forEach((x, i) => { [x.scrollTop, x.scrollLeft] = scroll[i] ?? [0, 0]; });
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
  if (!T.installed && section === 'tracon') section = 'ideas';
  const asked = S.ideas.reduce((n, i) => n + hk.openQuestions(i).length, 0);
  document.title = `${asked ? `(${asked}) ` : ''}Idea Kitchen`;
  const busy = T.flights.filter((f) => !['landed', 'cruising'].includes(f.state)).length;
  const item = (id, label, small) => `<button data-act="section ${id}" ${section === id ? 'aria-current="page"' : ''}>${label}${small ? `<small>${small}</small>` : ''}</button>`;
  paint($('nav'), item('ideas', 'Ideas', `${S.ideas.filter((i) => i.status === 'running').length} running`) + item('housekeeping', 'Housekeeping', asked ? `<strong>${count(asked, 'question')} for you</strong>` : 'talk to the PM')
    + (T.installed ? item('tracon', 'TRACON', T.running ? `${busy} active` : 'not running') : ''));
  $('ideas').hidden = section !== 'ideas';
  $('tracon').hidden = section !== 'tracon';
  $('housekeeping').hidden = section !== 'housekeeping';
  if (section === 'housekeeping') housekeeping();
  if (section === 'tracon') paint($('tracon'), traconPage());
}

// ---- housekeeping ----
const deskIdea = () => S.ideas.find((i) => i.id === desk.id && i.status !== 'preparing') ?? hk.firstIdea(S.ideas.filter((i) => i.status !== 'preparing'));
function rightNow(i) {
  const [k, s] = Object.entries(i.steps).find(([, x]) => x.status === 'running') ?? [];
  if (!s) return `<p>${i.status === 'running' ? (S.settings.paused ? 'The kitchen is paused.' : S.blockedBy ? 'Waiting for your usage window.' : i.thinking ? 'The PM is choosing the next step.' : 'Between two agents.') : i.status === 'queued' ? 'In the queue.' : `No agent is working. ${esc(STATUS[i.status])}.`}</p>${i.error ? `<p class="error">${esc(i.error)}</p>` : ''}`;
  return `<div class="now">${cell('running', s.label, join(kitchenLine(k, s), ranOn(s), minutes(s)))}${i.doing ? `<p class="muted clip2">${esc(i.doing)}</p>` : ''}</div>`;
}
function housekeeping() {
  const i = deskIdea();
  $('hk-cards').hidden = !i; $('hk-empty').hidden = Boolean(i);
  if (!i) return;
  desk.id = i.id;
  if (!(i.id in desk.raw)) { desk.raw[i.id] = null; api(`ideas/${encodeURIComponent(i.id)}/file?path=IDEA.md`).then((r) => { desk.raw[i.id] = r.text; render(); }, () => { delete desk.raw[i.id]; }); }
  paint($('hk-picker'), hk.picker(S.ideas.filter((x) => x.status !== 'preparing'), i.id, STATUS));
  paint($('hk-questions'), hk.questions(i));
  paint($('hk-status'), hk.status(i, rightNow(i)));
  const log = $('hk-chat'), low = log.scrollHeight - log.scrollTop - log.clientHeight < 60, before = log.painted;
  paint(log, hk.chat(i));
  if (low && before !== log.painted) log.scrollTop = log.scrollHeight;
  paint($('hk-memory'), hk.memory(i, S.memory));
  paint($('hk-decisions'), hk.decisions(i, desk.filter));
  paint($('hk-plan'), hk.plan(i, desk.raw[i.id]));
}
const toDesk = (what, body) => api(`ideas/${encodeURIComponent(desk.id)}/${what}`, body);

// ---- board ----
function stageCell(idea, proposal, stage) {
  const entries = Object.entries(idea.steps).filter(([, s]) => s.stage === stage && s.proposal === proposal?.key && s.status !== 'skipped'), steps = entries.map(([, s]) => s);
  if (stage === 'evidence' && idea.chain === 'short') return '<span class="muted">With the research</span>';
  if (!steps.length) return ['not_viable', 'dropped'].includes(proposal?.outcome) ? '<span class="muted">Skipped</span>' : `${icon('wait')}<span class="sr">Not started</span>`;
  const last = steps.at(-1), r = last.result;
  if (last.status === 'running') return cell('running', last.label, S.blockedBy ? 'waiting' : join(kitchenLine(entries.at(-1)[0], last), minutes(last), used(idea, last)));
  if (last.status !== 'done') return cell('bad', last.label, last.status);
  const label = {
    forge: () => { const v = steps.findLast((s) => s.result?.proposals)?.result; return v ? [idea.selected ? 'done' : 'wait', idea.selected ? `${idea.proposals.length} kept of ${v.proposals.length}` : last.label, count(steps.length, 'agent')] : ['wait', last.label]; },
    evidence: () => [r.wrong ? 'warn' : 'done', 'confirmed' in r ? `${count(r.confirmed, 'claim')} confirmed` : last.label, r.wrong ? `${r.wrong} corrected` : ''],
    business: () => [{ yes: 'done', conditional: 'warn', no: 'bad' }[r.viable], { yes: 'Viable', conditional: 'Viable if…', no: 'Not viable' }[r.viable], r.price],
    pm: () => [r.tasks ? 'done' : 'wait', r.tasks ? `${count(proposal.tasks ?? r.tasks?.length, 'task')} planned` : last.label],
    build: () => { const n = steps.filter((s) => /^Coder \d/.test(s.label)).length, f = steps.length - n; return [r.checks_pass ? (n === proposal.tasks ? 'done' : 'wait') : 'warn', `${n} of ${proposal.tasks} tasks`, f ? count(f, 'fix round') : '']; },
    test: () => { const q = steps.findLast((s) => s.result?.verdict)?.result, u = steps.findLast((s) => 'score' in (s.result ?? {}))?.result; return [q.verdict === 'pass' && u?.score >= 7 ? 'done' : 'warn', `QA ${q.verdict}, ${q.passed} of ${q.passed + q.failed + q.not_run}`, u ? `Usability ${u.score} of 10` : '']; },
    decision: () => [OUTCOME[r.decision][0], OUTCOME[r.decision][1], `${Math.round(r.score)} of 100`],
  }[stage]();
  return cell(...label);
}

function board() {
  if (!S.ideas.length) return '<p class="empty">Nothing here yet. Paste an idea above. It gets its own git repository, and the raw text is the first commit.</p>';
  const rows = S.ideas.map((i) => {
    const cost = Object.values(i.steps).reduce((a, s) => a + (s.cost ?? 0), i.spent + i.pm.cost);
    const meta = `${i.status === 'done' && i.proposals.every((p) => p.outcome === 'dropped') ? 'Finished, nothing built' : STATUS[i.status]}${cost ? `, about $${cost.toFixed(2)} at API prices` : ''}`;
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
    <button ${i.status === 'waiting' ? 'class="primary"' : ''} data-act="talk">${i.status === 'waiting' ? 'Answer the question' : 'Talk to the PM'}</button>
    ${active ? '<button data-act="stop">Stop</button>' : ['stopped', 'failed'].includes(i.status) ? '<button class="primary" data-act="resume">Resume from the last finished step</button>' : ''}
    <button data-act="close">Close</button></div></div>
    <p class="muted">${esc(STATUS[i.status])}. Repository: <code>${esc(i.path)}</code></p>
    ${i.error ? `<p class="error">${esc(i.error)}</p>` : ''}${verdicts.length ? `<ul class="verdicts">${verdicts.join('')}</ul>` : ''}
    <div class="tabs" role="tablist" aria-label="What to show">${tab('steps', 'Agents')}${tab('files', 'Files')}${tab('commits', 'Commits')}${tab('share', 'Sharing')}</div></div>${body(i)}`;
}

function sharing(i) {
  const s = loaded.share;
  if (!s) return '<div class="panel"><p class="muted">Asking GitHub…</p></div>';
  if (!s.login) return '<div class="panel"><p>Sharing uses the GitHub command line, <code>gh</code>. Install it, run <code>gh auth login</code>, and open this page again in half a minute.</p></div>';
  const cook = `<label>Your kitchen name <input name="name" required maxlength="40" placeholder="Shown on the flag" value="${esc(S.settings.cook)}"></label>`;
  if (!i.shared) return `<div class="panel"><form class="stack" data-form="share">
    <h3>Share this idea</h3>
    <p>This makes a <strong>private</strong> repository <code>${esc(`${s.login}/idea-${i.id}`)}</code> on GitHub and sends the idea there. Only people you invite can see it. They will see:</p>
    <ul><li>all ${s.files} files and all ${s.commits} commits, older versions included: the raw idea, the arguments, the business case and the code</li>
      <li>who made the commits: ${esc(s.authors.join(', '))}</li>
      <li>what each agent concluded, its model and its cost. Not your Claude account, sessions or logs</li>
      <li>what you added, the PM's decisions, questions with your answers, its log, and what it remembers for this idea. Not your conversation with it, and not what it remembers for every idea</li>
      ${s.ownerInside ? '<li><strong>Your <code>owner.md</code></strong> as it was when you dropped the idea. It is in <code>forge/brief.md</code> and stays in the history</li>' : ''}
      ${s.homePaths.length ? `<li>your home folder's path, in ${esc(s.homePaths.slice(0, 5).join(', '))}${s.homePaths.length > 5 ? ` and ${s.homePaths.length - 5} more` : ''}</li>` : ''}</ul>
    ${cook}
    <label class="check"><input type="checkbox" name="agree" required> They may see all of this</label>
    <button class="primary" type="submit">Make the private repository</button><p class="error" role="alert"></p></form></div>`;
  const link = `https://github.com/${i.shared.name}`, busy = ['running', 'queued'].includes(i.status);
  const news = { same: 'You have the newest version.', ahead: 'You have work that is not there yet. The next run sends it.', behind: 'Someone has gone further than your copy.', diverged: 'You and someone else both went on. The next run has one agent bring the two together, and keeps both originals.' }[s.news];
  return `<div class="panel"><div><h3>The flag</h3><p>${s.flag ? `<strong>${s.flag.mine ? 'You are' : `${esc(s.flag.who)} is`} cooking</strong> since ${esc(day(s.flag.since))}.${s.flag.mine ? '' : ' Your kitchen starts no agent until it is free.'}` : '<strong>Free.</strong> Resume takes it, so only one kitchen works on this idea at a time.'}</p></div>
    <div><h3>The work</h3><p>${busy ? 'Each step is sent when it is finished.' : news} <a href="${esc(link)}" target="_blank" rel="noreferrer">${esc(i.shared.name)}</a></p>${s.error ? `<p class="error">${esc(s.error)}</p>` : ''}
      <br><div class="actions"><button data-act="pull" ${busy ? 'disabled' : ''}>Get the newest version</button>${['AGENT_WORKS', 'OWNER_WORKS', 'LOG'].map((f, n) => `<button data-act="file housekeeping/${f}.md">${['What agents can do', 'What people must do', 'Log'][n]}</button>`).join('')}</div></div>
    <form class="stack" data-form="invite"><h3>People</h3><p>${esc(s.people.members.join(', ') || s.login)}${s.people.invited.length ? `<br><span class="muted">Invited: ${esc(s.people.invited.join(', '))}</span>` : ''}</p>
      <label>GitHub username <input name="user" required maxlength="39" autocapitalize="none" spellcheck="false"></label>
      <p class="muted">GitHub sends them an invitation by email. They can then read everything and change it, and their agents' code runs on your computer when you go on with it. In their own Idea Kitchen they join with <code>${esc(i.shared.name)}</code>.</p>
      <button type="submit">Invite</button><p class="error" role="alert"></p></form></div>`;
}

function body(i) {
  if (view.tab === 'share') return sharing(i);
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
    const kind = { running: 'running', done: 'done', skipped: 'idle' }[s.status] ?? 'bad';
    return `<button data-act="step ${esc(k)}" aria-current="${view.pick === k}">${cell(kind, s.label, join(p?.title, ranOn(s), minutes(s), used(i, s), s.commits?.length ? count(s.commits.length, 'commit') : ''))}</button>`;
  });
  const s = i.steps[view.pick], f = s && flightOf(i, s);
  return `<div class="split"><div class="pick">${steps.join('') || '<p class="muted">No agent has started.</p>'}</div><div class="read" tabindex="0">${s ? `${s.result?.summary ? `<p>${esc(s.result.summary)}</p><br>` : ''}${s.instructions ? `<p class="muted">The PM told this agent: ${esc(s.instructions)}</p><br>` : ''}${s.error ? `<p class="error">${esc(s.error)}</p><br>` : ''}${f ? `<p><button data-act="dag ${esc(f.callsign)}">Show its DAG</button></p><br>` : ''}<pre>${esc(loaded.text)}</pre>` : '<p class="muted">Choose an agent to see its work.</p>'}</div></div>`;
}

async function loadDetail() {
  if (!view) return;
  const { id, tab, pick } = view, base = `ideas/${encodeURIComponent(id)}`;
  const next = { id };
  if (tab === 'commits') next.commits = await api(`${base}/commits`);
  if (tab === 'share') { // GitHub can take seconds; the rest of the page does not wait for it
    const page = api(`${base}/share`);
    next.share = await Promise.race([page, new Promise((r) => setTimeout(r, 200, loaded.id === id ? loaded.share : undefined))]);
    page.then((share) => { if (view?.id === id && view.tab === tab) { loaded = { id, share }; render(); } }, () => {});
  }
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
    .map(([k, s]) => `<span aria-hidden="true">${esc(kitchenLine(k, s))}: </span>${esc(`${STAGES.find(([id]) => id === s.stage)?.[1] ?? (s.stage === 'custom' ? 'Extra' : 'Merge')} (${s.label})`)} on ${esc(i.title)}${s.account ? `, using ${esc(ranOn(s))}` : ''}`));
  const queued = S.ideas.filter((i) => i.status === 'queued').length;
  const wait = S.blockedBy && `Waiting for your usage window. Continues ${day(S.blockedBy.resetsAt)}.`;
  const asks = S.ideas.filter((i) => i.status === 'waiting').length;
  const now = S.settings.paused ? `Paused.${running.length ? ` Finishing: ${running.join('; ')}.` : ''}` : running.length ? running.join('; ') : wait || (S.ideas.some((i) => i.status === 'running') ? 'The PM is choosing the next step' : 'Idle');
  paint($('now'), now + (queued ? ` (${queued} queued)` : '') + (asks ? `. ${count(asks, 'idea')} ${asks === 1 ? 'waits' : 'wait'} for your answer` : ''));
  $('pause').textContent = S.settings.paused ? 'Continue' : 'Pause';
  paint($('usage'), Object.entries(WINDOWS).filter(([k]) => S.usage[k]).map(([k, { name }]) => {
    const w = S.usage[k], used = w.resetsAt > S.now ? Math.round(w.used) : 0;
    return `<label>${name}: ${used}%<span>${timeLeft(k, w.resetsAt, S.now)}</span><meter min="0" max="100" high="${S.settings.stopAtUsage}" value="${used}"></meter></label>`;
  }).join(''));
  const { account } = S.settings, mine = S.accounts.find((a) => a.id === account);
  const option = ([id, label, off]) => `<option value="${esc(id)}" ${off ? 'disabled' : ''}>${esc(label)}</option>`;
  paint($('settings').elements.account, (mine ? S.accounts : [{ id: account, name: accountName(account) }, ...S.accounts]).map((a) => option([a.id, a.signedIn === false ? `${a.name} (signed out)` : a.name, a.signedIn === false])).join(''));
  const fallback = `Account default${mine?.defaultModel ? ` (${mine.defaultModel})` : ''}`;
  for (const [name, none] of [['model', 'The PM chooses'], ['pmModel', S.settings.model ? 'Same as the agents' : fallback]]) {
    const model = S.settings[name], known = !model || MODELS.some(([id]) => id === model);
    paint($('settings').elements[name], [['', none], ...MODELS, ...(known ? [] : [[model, model]]), [OTHER, 'Another model ID…']].map(option).join(''));
  }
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
    if (!S.memory) throw new Error('the program was updated while it ran. Stop it and run npm start again.');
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
    else if (verb === 'talk') { section = 'housekeeping'; desk.id = view.id; }
    else if (verb === 'hk') desk.id = arg;
    else if (verb === 'decisions') desk.filter = arg;
    else if (verb === 'object') { const d = deskIdea().pm.decisions.find((x) => x.id === arg), box = $('hk-say').elements.text; box.value = `About the decision "${d.title}": `; box.focus(); }
    else if (verb === 'option') { const [id, n] = arg.split(' '), q = deskIdea().pm.questions.find((x) => x.id === id); await toDesk('answer', { question: id, text: n === 'you' ? 'You decide.' : q.options[n] }); }
    else if (verb === 'forget') await toDesk('forget', { memory: arg });
    else if (verb === 'nudge') await toDesk('nudge', {});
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
  try { await api('ideas', { ideas: ideasInBox(), shareable: $('shareable').checked }); $('text').value = ''; } catch (err) { $('drop-error').textContent = err.message; }
  preview();
  refresh();
});
const fields = (form) => Object.fromEntries([...form.elements].filter((x) => x.name).map((x) => [x.name, x.type === 'checkbox' ? x.checked : x.value.trim()]));
async function send(form, path) {
  const button = form.querySelector('[type=submit]'), label = button.textContent;
  button.disabled = true; button.textContent = 'One moment…'; form.querySelector('.error').textContent = '';
  try { const r = await api(path, fields(form)); loaded = {}; await refresh(); return r; } catch (err) { form.querySelector('.error').textContent = err.message; return null; } finally { button.disabled = false; button.textContent = label; }
}
document.addEventListener('submit', (e) => {
  const what = e.target.dataset.form;
  if (!what) return;
  e.preventDefault();
  send(e.target, `ideas/${encodeURIComponent(view.id)}/${what}`).then((r) => { if (r && what === 'invite') document.querySelector('[data-form=invite] input').value = ''; });
});
for (const [id, path] of [['hk-say', 'message'], ['hk-add', 'append']]) {
  $(id).addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await send(e.target, `ideas/${encodeURIComponent(desk.id)}/${path}`)) { e.target.reset(); $('hk-chat').scrollTop = $('hk-chat').scrollHeight; }
  });
}
$('hk-say').elements.text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('hk-say').requestSubmit(); } });
$('hk-questions').addEventListener('submit', async (e) => {
  e.preventDefault();
  const question = e.target.dataset.answer;
  try { await toDesk('answer', { question, text: e.target.elements[`a-${question}`].value }); } catch (err) { alert(err.message); }
  refresh();
});
$('join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await send(e.target, 'join');
  if (r) { e.target.reset(); $('join-box').open = false; view = { id: r.id, tab: 'share', pick: null }; refresh(); }
});
$('settings').addEventListener('change', async (e) => {
  const { name, type } = e.target;
  let { value } = e.target;
  if (value === OTHER) value = prompt('Exact model ID, as Claude Code expects it:', S.settings[name])?.trim() ?? S.settings[name];
  try { S = await api('settings', { [name]: type === 'number' ? Number(value) : value }); } catch (err) { alert(err.message); }
  e.target.blur();
  render();
});
$('settings').addEventListener('submit', (e) => e.preventDefault());
$('pause').addEventListener('click', async () => { S = await api('settings', { paused: !S.settings.paused }); render(); });
loop();
