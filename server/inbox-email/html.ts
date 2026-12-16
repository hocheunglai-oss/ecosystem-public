import { parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { EmailSyncError } from './config.ts';

const skipped = new Set(['script', 'style', 'template', 'svg', 'iframe', 'object', 'noscript', 'head', 'title']);
const block = new Set(['div', 'p', 'br', 'hr', 'li', 'section', 'tr', 'table', 'blockquote', 'pre']);

/** Inert HTML only. Retain Outlook's cell boundaries instead of accepting Graph's flattened table text. */
export function emailHtmlText(html: string): string {
  const doc = parseFragment(html);
  let nodes = 0;
  function render(node: Html.Node, depth: number, pre = false): string {
    if (++nodes > 30_000 || depth > 80) throw new EmailSyncError('response_oversized');
    if (node.nodeName === '#text' && 'value' in node) return pre ? node.value : node.value.replace(/\s+/g, ' ');
    if (!('childNodes' in node)) return '';
    const tag = node.nodeName;
    if (skipped.has(tag)) return '';
    if ('attrs' in node && node.attrs.some(a => a.name === 'hidden' ||
      (a.name === 'style' && /(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)/i.test(a.value)) ||
      (a.name === 'id' && /^(?:x_)*signature$/i.test(a.value)))) return '';
    if (tag === 'tr') {
      const cells = node.childNodes.filter(c => c.nodeName === 'td' || c.nodeName === 'th');
      const values = cells.map(c => render(c, depth + 1));
      // One/two-cell layout tables often wrap the actual nested enquiry or an entire message.
      if (values.length < 3) return '\n' + values.join(' ') + '\n';
      return '\n' + values.map(v => v.replace(/\s+/g, ' ').trim()).join('\t') + '\n';
    }
    const keepLines = pre || tag === 'pre' || ('attrs' in node && node.attrs.some(a =>
      a.name === 'style' && /white-space\s*:\s*(?:pre\b|break-spaces)/i.test(a.value)));
    const content = node.childNodes.map(c => render(c, depth + 1, keepLines)).join('');
    if (tag === 'blockquote') return '\n-----Original Message-----\n' + content + '\n';
    return block.has(tag) ? '\n' + content + '\n' : content;
  }
  return render(doc, 0).replace(/\u00a0/g, ' ').replace(/^ +| +$/gm, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}
