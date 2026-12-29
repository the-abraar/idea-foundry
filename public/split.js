// One paste, many ideas: lines of --- separate them; failing that, a paste that starts as a list is one idea per item.
export function splitIdeas(text) {
  const t = text.replace(/\r/g, '').trim();
  if (/^-{3,}\s*$/m.test(t)) return t.split(/^-{3,}\s*$/m).map((s) => s.trim()).filter(Boolean);
  const item = /^(?:[-*•]|\d+[.)])\s+/;
  const lines = t.split('\n');
  if (!item.test(lines[0]) || lines.filter((l) => item.test(l)).length < 2) return t ? [t] : [];
  const ideas = [];
  for (const l of lines) item.test(l) ? ideas.push(l.replace(item, '')) : (ideas[ideas.length - 1] += `\n${l}`);
  return ideas.map((s) => s.trim()).filter(Boolean);
}
