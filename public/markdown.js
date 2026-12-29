// Small Markdown to HTML. Agents quote web pages in these files, so everything is escaped before any tag is added.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const inline = (s) => esc(s).split(/(`[^`]+`)/).map((part) => (/^`[^`]+`$/.test(part) ? `<code>${part.slice(1, -1)}</code>` : part
  .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>')
  .replace(/(^|[\s(])(https?:[^\s<)]+[^\s<).,;:])/g, '$1<a href="$2" target="_blank" rel="noreferrer noopener">$2</a>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>'))).join('');

const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => inline(c.trim().replaceAll('\\|', '|')));

export function markdown(text) {
  const lines = text.replace(/\r/g, '').split('\n'), out = [];
  const special = /^(#{1,6} |```|\s*([-*+]|\d+[.)])\s|>|\||-{3,}\s*$)/;
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    if (l.startsWith('```')) {
      const start = ++i;
      while (i < lines.length && !lines[i].startsWith('```')) i++;
      out.push(`<pre>${esc(lines.slice(start, i++).join('\n'))}</pre>`);
    } else if (/^#{1,6} /.test(l)) {
      const level = Math.min(6, l.indexOf(' ') + 2);
      out.push(`<h${level}>${inline(l.replace(/^#+ /, ''))}</h${level}>`); i++;
    } else if (l.startsWith('|') && /^\|?[\s:|-]+$/.test(lines[i + 1] ?? '')) {
      const head = cells(l), rows = [];
      for (i += 2; i < lines.length && lines[i].startsWith('|'); i++) rows.push(cells(lines[i]));
      out.push(`<div class="scroll"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if (/^\s*([-*+]|\d+[.)])\s/.test(l)) {
      const tag = /^\s*\d/.test(l) ? 'ol' : 'ul', items = [];
      for (; i < lines.length && lines[i].trim() && (/^\s*([-*+]|\d+[.)])\s/.test(lines[i]) || /^\s/.test(lines[i])); i++) {
        const m = lines[i].match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);
        if (m) items.push(`<li${m[1].length > 1 ? ' class="nested"' : ''}>${inline(m[2]).replace(/^\[( |x)\]/i, (_, x) => (x === ' ' ? '☐' : '☑'))}`);
        else items[items.length - 1] += ` ${inline(lines[i].trim())}`;
      }
      out.push(`<${tag}>${items.map((x) => `${x}</li>`).join('')}</${tag}>`);
    } else if (l.startsWith('>')) {
      const quote = [];
      while (i < lines.length && lines[i].startsWith('>')) quote.push(inline(lines[i++].replace(/^>\s?/, '')));
      out.push(`<blockquote>${quote.join('<br>')}</blockquote>`);
    } else if (/^-{3,}\s*$/.test(l)) { out.push('<hr>'); i++; } else if (!l.trim()) i++;
    else {
      const para = [lines[i++]];
      while (i < lines.length && lines[i].trim() && !special.test(lines[i])) para.push(lines[i++]);
      out.push(`<p>${para.map(inline).join(' ')}</p>`);
    }
  }
  return out.join('\n');
}
