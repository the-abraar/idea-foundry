// The Housekeeping page: questions for the owner, what the PM is doing, the conversation, decisions and the plan. Only builds HTML.
import { esc, markdown } from './markdown.js';

const URGENCY = { now: 'Now', soon: 'Soon', whenever: 'Whenever' }, IMPORTANCE = { vital: 'Vital', high: 'Important', normal: 'Normal' };
const rank = (o, v) => Object.keys(o).indexOf(v);
export const day = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const time = (t) => `<time class="muted">${esc(day(t))}</time>`;
export const openQuestions = (i) => (i.pm?.questions ?? []).filter((q) => q.state === 'open');

/** The one the owner most likely wants: waiting for an answer, then running, then the newest. */
export const firstIdea = (ideas) => ideas.find((i) => i.status === 'waiting') ?? ideas.find((i) => openQuestions(i).length) ?? ideas.find((i) => i.status === 'running') ?? ideas.at(-1);

export function picker(ideas, id, status) {
  return ideas.map((i) => {
    const n = openQuestions(i).length;
    return `<button data-act="hk ${esc(i.id)}" ${i.id === id ? 'aria-current="true"' : ''}>${esc(i.title)}<small>${esc(status[i.status])}${n ? `, <strong>${n} question${n === 1 ? '' : 's'}</strong>` : ''}</small></button>`;
  }).join('');
}

export function questions(i) {
  const open = openQuestions(i).sort((a, b) => Boolean(b.pause) - Boolean(a.pause) || rank(IMPORTANCE, a.importance) - rank(IMPORTANCE, b.importance) || rank(URGENCY, a.urgency) - rank(URGENCY, b.urgency));
  const settled = i.pm.questions.filter((q) => q.state !== 'open').reverse();
  const cards = open.map((q) => `<li class="${q.pause ? 'question stop' : 'question'}">
    <p class="tags">${q.pause ? '<span class="tag bad">Work is paused for this</span>' : ''}<span class="tag">Importance: ${esc(IMPORTANCE[q.importance] ?? 'Normal')}</span><span class="tag">Urgency: ${esc(URGENCY[q.urgency] ?? 'Soon')}</span></p>
    <h3>${esc(q.question)}</h3>${q.why ? `<p>${esc(q.why)}</p>` : ''}${q.meanwhile ? `<p class="muted">Until you answer: ${esc(q.meanwhile)}</p>` : ''}
    <div class="actions">${q.options.map((o, n) => `<button data-act="option ${esc(q.id)} ${n}">${esc(o)}</button>`).join('')}${q.app ? '' : `<button data-act="option ${esc(q.id)} you">You decide</button>`}</div>
    ${q.app ? '' : `<form class="say" data-answer="${esc(q.id)}"><label class="sr" for="a-${esc(q.id)}">Your own answer to: ${esc(q.question)}</label><input id="a-${esc(q.id)}" name="a-${esc(q.id)}" maxlength="20000" required placeholder="Or write your own answer"><button type="submit">Answer</button></form>`}</li>`);
  return `<h2>Questions for you</h2>${cards.length ? `<ul class="plain">${cards.join('')}</ul>` : '<p class="muted">None. The PM decides by itself and asks only when it needs something from you.</p>'}
    ${settled.length ? `<details data-key="settled"><summary>Settled (${settled.length})</summary><ul class="plain small">${settled.map((q) => `<li>${esc(q.question)}<div class="muted">${q.state === 'answered' ? `You: ${esc(q.answer)}` : `Closed by the PM. ${esc(q.note ?? '')}`}</div></li>`).join('')}</ul></details>` : ''}`;
}

/** `now` is the line about the agent at work, made by the app from what really runs, not by the PM. */
export function status(i, now) {
  const { pm } = i, who = { work: '', pm: 'PM', owner: 'You' };
  return `<h2>What the PM says</h2>
    ${pm.status ? `<div class="doc">${markdown(pm.status)}</div>${pm.statusAt ? `<p class="muted">Written ${esc(day(pm.statusAt))}</p>` : ''}` : '<p class="muted">Nothing yet. The PM writes here when it starts.</p>'}
    <h3>Right now</h3>${now}
    ${pm.interim.length ? `<h3>For now, and likely to change</h3><ul>${pm.interim.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    <h3>What has happened</h3>${pm.log.length ? `<ol class="plain small log" tabindex="0" aria-label="What has happened, newest first">${pm.log.toReversed().map((l) => `<li>${time(l.at)} ${who[l.kind] ? `<span class="tag">${who[l.kind]}</span> ` : ''}${esc(l.text)}</li>`).join('')}</ol>` : '<p class="muted">Nothing yet.</p>'}`;
}

export function chat(i) {
  const { pm } = i;
  const lines = pm.chat.map((c) => `<li class="${c.who === 'you' ? 'you' : 'pm'}"><p class="muted">${c.who === 'you' ? 'You' : 'PM'}, ${esc(day(c.at))}</p>${c.who === 'you' ? `<div class="own">${esc(c.text)}</div>` : `<div class="doc">${markdown(c.text)}</div>`}</li>`);
  const waits = i.thinking ? '<li class="pm muted">The PM is thinking…</li>' : pm.error ? `<li><p class="error">The PM could not answer: ${esc(pm.error)}</p><button data-act="nudge">Ask again</button></li>` : '';
  return lines.length || waits ? lines.join('') + waits : '<li class="muted">Ask anything, at any time: why something was decided, how it is going, or to change it. You can also tell the PM how to work, for example "always ask me about prices" or "use cheaper models".</li>';
}

export function memory(i, everywhere) {
  const own = i.pm.memory.filter((m) => !m.forgotten), all = [...everywhere.map((m) => [m, 'every idea']), ...own.map((m) => [m, 'this idea'])];
  return `<details data-key="memory"><summary>What the PM remembers (${all.length})</summary>${all.length ? `<ul class="plain small">${all.map(([m, where]) => `<li class="row"><span>${esc(m.text)} <span class="muted">For ${where}</span></span><button data-act="forget ${esc(m.id)}" aria-label="Forget: ${esc(m.text)}">Forget</button></li>`).join('')}</ul>` : '<p class="muted">Nothing yet. Write "remember that…" to the PM.</p>'}</details>`;
}

export function decisions(i, filter) {
  const all = i.pm.decisions, active = all.filter((d) => d.state === 'active'), shown = (filter === 'active' ? active : all).toReversed();
  const pick = (id, label, n) => `<button data-act="decisions ${id}" aria-pressed="${filter === id}">${label} (${n})</button>`;
  return `<div class="row"><h2>Decisions</h2><div class="actions">${pick('all', 'All', all.length)}${pick('active', 'In force', active.length)}</div></div>
    ${shown.length ? `<ul class="plain decisions">${shown.map((d) => `<li class="${d.state === 'active' ? '' : 'gone'}"><h3>${d.state === 'active' ? esc(d.title) : `<s>${esc(d.title)}</s>`}</h3><p>${esc(d.why)}</p>
      ${d.state === 'active' ? `<div class="row">${time(d.at)}<button data-act="object ${esc(d.id)}" aria-label="Ask to change: ${esc(d.title)}">Ask to change</button></div>` : `<p><strong>${d.state === 'changed' ? 'Changed' : 'Removed'}</strong> ${esc(day(d.changedAt ?? d.at))}${d.note ? `, ${esc(d.note)}` : ''}</p>`}</li>`).join('')}</ul>` : '<p class="muted">No major decision yet.</p>'}`;
}

export function plan(i, raw) {
  return `<h2>Your idea</h2><p class="muted">What you have sent stays as it is. You can only add.</p>
    <div class="own frozen" tabindex="0">${esc(raw ?? '')}</div>${i.pm.added.map((a) => `<p class="muted">Added ${esc(day(a.at))}</p><div class="own frozen">${esc(a.text)}</div>`).join('')}`;
}
