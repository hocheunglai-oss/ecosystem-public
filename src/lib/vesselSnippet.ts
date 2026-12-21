import { isValidImo } from '../vendor/fcuno/lib/enquiryWorksheetParser';

// Accept a deliberately pasted vessel/IMO pair, never infer a number from free-form text.
export function vesselAndImo(text: string) {
  if (text.length > 2000) return;
  const match = text.trim().match(/^([\p{L}\d][\p{L}\d .'-]*?)\s+\((\d{7})\)$/iu);
  if (!match || match[2].startsWith('0') || !isValidImo(match[2]) || !/\p{L}/u.test(match[1]) || /\d{7}|\bIMO\b|-$/.test(match[1].toUpperCase())) return;
  return { vessel: match[1].trim().replace(/\s+/g, ' ').toUpperCase(), imo: match[2] };
}

// Treat text from a web page as an unconfirmed suggestion. Never fetch the clipboard or its links.
export function vesselSnippet(text: string) {
  if (text.length > 2000) return;
  const compact = vesselAndImo(text);
  if (compact) return compact;
  const numbers = new Set(text.match(/\b\d{7}\b/g));
  if (numbers.size !== 1) return;
  const [imo] = numbers;
  if (imo.startsWith('0') || !isValidImo(imo)) return;
  const candidates = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const s = line.replace(/\*{1,3}/g, '').trim().replace(/\s+/g, ' ');
    const sentence = s.match(/^(?:the )?IMO(?: number)? (?:for|of) (?:the vessel )?(.{1,80}?) (?:is|:)\s*(\d{7})\b/i);
    const title = s.match(/^([^,|:()]{1,80}?)(?:, [^,|:()]{1,60}?)?\s*(?:[-–—|·(]|,)\s*IMO(?: number)?\s*[:#]?\s*(\d{7})\b/i);
    const labelled = s.match(/^([\p{L}\d][\p{L}\d .'-]{0,79}?) IMO\s*:?\s*(\d{7})$/iu);
    const reverse = s.match(/^IMO(?: number)?\s*[:#]?\s*(\d{7})\s*[-–—|·:]\s*([^,|:()]{1,80})(?:,|\s*[|()]|$)/i);
    const name = (sentence?.[1] ?? title?.[1] ?? labelled?.[1] ?? reverse?.[2])?.trim().replace(/^(?:the )?vessel\s+/i, '').toUpperCase();
    if (!name || !/^[\p{L}\d][\p{L}\d .'-]*$/u.test(name) || !/\p{L}/u.test(name) || /\bIMO\b|\d{7}/.test(name)) continue;
    candidates.add(name);
  }
  if (candidates.size === 1) return { vessel: [...candidates][0], imo };
}
