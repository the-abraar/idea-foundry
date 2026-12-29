import { esc } from './markdown.js';

const W = 250, H = 50, GAP = 18, DOWN = 30;

/** Top to bottom: each node sits one row below its parent; calls made at the same time share a row. */
export function layout(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n])), rows = [], at = new Map();
  const depth = (n) => {
    const chain = [];
    while (n && !at.has(n.id) && !chain.includes(n)) { chain.push(n); n = byId.get(n.parent); }
    let d = n && at.has(n.id) ? at.get(n.id).row : -1;
    for (const c of chain.reverse()) {
      d++;
      const row = (rows[d] ??= []);
      at.set(c.id, { row: d, x: row.length * (W + GAP), y: d * (H + DOWN) });
      row.push(c);
    }
  };
  nodes.forEach(depth);
  return { at, width: Math.max(1, ...rows.map((r) => r.length)) * (W + GAP) - GAP, height: Math.max(1, rows.length) * (H + DOWN) - DOWN };
}

const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const took = (ms) => (ms < 60_000 ? `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s` : `${Math.round(ms / 60_000)} min`);

export function dag(nodes) {
  const { at, width, height } = layout(nodes);
  const edges = nodes.filter((n) => at.has(n.parent)).map((n) => {
    const a = at.get(n.parent), b = at.get(n.id), x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, mid = (y1 + b.y) / 2;
    return `<path d="M${x1} ${y1}C${x1} ${mid} ${x2} ${mid} ${x2} ${b.y}"/>`;
  });
  const boxes = nodes.map((n) => {
    const { x, y } = at.get(n.id), detail = (n.detail ?? '').replace(/\s+/g, ' ');
    const right = n.kind === 'turn' && n.tokens ? `${Math.round(n.tokens / 1000)}k tokens` : n.end ? took(n.end - n.start) : 'running';
    return `<g class="${n.kind}${n.end || n.kind === 'turn' ? '' : ' live'}"><title>${esc(`${n.label}: ${n.detail ?? ''}`)}</title><rect x="${x}" y="${y}" width="${W}" height="${H}" rx="7"/>
      <text class="name" x="${x + 11}" y="${y + 20}">${esc(cut(n.label, 20))}</text><text class="small" x="${x + W - 11}" y="${y + 20}" text-anchor="end">${right}</text>
      <text class="small" x="${x + 11}" y="${y + 38}">${esc(cut(detail, 37))}</text></g>`;
  });
  return `<svg width="${width + 2}" height="${height + 2}" viewBox="-1 -1 ${width + 2} ${height + 2}" role="img" aria-label="Steps of this session, first at the top">${edges.join('')}${boxes.join('')}</svg>`;
}
