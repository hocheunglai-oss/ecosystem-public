import { ArrowUpRight, Link2 } from 'lucide-react';
import { linkTitle, textLinks, type Reference } from './lib/textLinks';

function SourceLink({ href, name }: { href: string; name: string }) {
  const host = new URL(href).host;
  return <a className="profile-source" href={href} title={href} target="_blank" rel="noopener noreferrer">
    <Link2 size={14} aria-hidden="true" /> {name}{host !== name && <small data-preserve-case>{host}</small>} <ArrowUpRight size={13} aria-hidden="true" />
  </a>;
}

export function ReferenceList({ links }: { links: Reference[] }) {
  return links.length ? <ul className="profile-references">{links.map(link => <li key={link.href}>
    <SourceLink href={link.href} name={link.name} />
    <small>{link.sections.join(' / ')}</small>
  </li>)}</ul> : null;
}

export default function TextWithLinks({ text, compact = false }: { text: string; compact?: boolean }) {
  const parts = textLinks(text);
  return <>{parts.map((part, index) => {
    if (!part.href) return part.text;
    const standalone = compact && /(?:^|\n)[ \t]*$/.test(parts[index - 1]?.text ?? '') && /^[ \t]*(?:\n|$)/.test(parts[index + 1]?.text ?? '');
    return part.named || standalone
      ? <SourceLink key={index} href={part.href} name={part.named ? part.text : linkTitle(part.href)} />
      : <a key={index} href={part.href} target="_blank" rel="noopener noreferrer" data-preserve-case>{part.text}</a>;
  })}</>;
}
