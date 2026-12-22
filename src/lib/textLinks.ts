import type { KnowledgeBlock } from './knowledge';

export type TextLinkPart = { text: string; href?: string; named?: boolean };

export function webAddress(value: string) {
  if (!/^(?:https?:\/\/|www\.)[^\s<>"\\]+$/i.test(value)) return;
  const href = /^www\./i.test(value) ? 'https://' + value : value;
  try {
    const url = new URL(href);
    if (url.hostname && !url.username && !url.password) return href;
  } catch { /* Keep malformed addresses as ordinary text. */ }
}

// Store a named link as ordinary text, compatible with existing revisions and exports.
export function namedLink(name: string, address: string) {
  const href = webAddress(address.trim());
  if (href && name.trim() && !/[\[\]\r\n]/.test(name) && name.trim().length <= 150)
    return '[' + name.trim() + '](<' + href + '>)';
}

/** Linkify web addresses only. Preserve path/query case and ordinary punctuation. */
export function textLinks(text: string): TextLinkPart[] {
  const result: TextLinkPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/\[([^\[\]\r\n]{1,150})\]\(<(https?:\/\/[^\s<>"\\]+)>\)|\b(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
    const start = match.index!;
    let value = match[0];
    if (!match[2]) {
      value = value.replace(/[.,;:!?]+$/, '');
      for (const [left, right] of [['(', ')'], ['[', ']'], ['{', '}']]) {
        let excess = value.split(right).length - value.split(left).length;
        while (excess-- > 0 && value.endsWith(right)) value = value.slice(0, -1);
      }
    }
    const href = webAddress(match[2] || value);
    if (!href) continue;
    if (start > cursor) result.push({ text: text.slice(cursor, start) });
    result.push(match[2] ? { text: match[1], href, named: true } : { text: value, href });
    cursor = start + value.length;
  }
  if (cursor < text.length) result.push({ text: text.slice(cursor) });
  return result;
}

// Only unpack complete, trailing source lines written by the editor.
export function splitSources(text: string) {
  const lines = text.split('\n');
  const sources: { name: string; url: string; raw: string }[] = [];
  while (lines.at(-1)?.startsWith('[')) {
    const raw = lines.at(-1)!;
    const [part, rest] = textLinks(raw);
    if (rest || !part?.named || !part.href) break;
    sources.push({ name: part.text, url: part.href, raw });
    lines.pop();
  }
  return { body: lines.join('\n'), sources: sources.reverse() };
}

export function linkTitle(href: string) {
  const { pathname, host } = new URL(href);
  const slug = pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    const name = decodeURIComponent(slug).replace(/[-_]+/g, ' ').trim();
    if (name.length <= 80 && /\p{L}/u.test(name)) return name;
  } catch { /* Unknown encoding. */ }
  return host;
}

export type Reference = { href: string; name: string; sections: string[] };
export function profileLinks(groups: { title: string; blocks: KnowledgeBlock[] }[],
  extra: { section: string; text: string }[] = [], sources: { section: string; name: string; href: string }[] = []) {
  const links = new Map<string, Reference>();
  function add(section: string, href: string, name?: string) {
    const link = links.get(href) ?? { href, name: '', sections: [] as string[] };
    if (!link.sections.includes(section)) link.sections.push(section);
    if (name && !link.name) link.name = name;
    links.set(href, link);
  }
  function scan(section: string, text: string) {
    for (const part of textLinks(text)) if (part.href) add(section, part.href, part.named ? part.text : undefined);
  }
  for (const { title, blocks } of groups) for (const block of blocks) {
    const location = [title, block.title].filter(Boolean).join(' · ');
    if (block.type === 'text') scan(location, block.text);
    else if (block.type === 'table') for (const row of block.rows) for (const cell of row.cells) scan(location, cell);
    else if (webAddress(block.url)) add(location, block.url, block.title);
  }
  for (const item of extra) scan(item.section, item.text);
  for (const source of sources) if (webAddress(source.href)) add(source.section, source.href, source.name);
  return [...links.values()].map(link => ({ ...link, name: link.name || linkTitle(link.href) }));
}

export function referenceTabTitle(title: string, role?: string) {
  return role === 'uploaded-documents' && /^uploaded documents$/i.test(title) ? 'Documents and Links' : title;
}
