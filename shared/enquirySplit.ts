// Offsets always refer to the unmodified message, including CRLF and greetings.
export function sourceLines(raw: string) {
  return Array.from(raw.matchAll(/[^\r\n]+/g), match => ({ at: match.index, text: match[0] }))
    .filter(line => line.text.trim());
}

const listNumber = /^\s*(\d{1,2})[.,):、]\s*(?=[^\d\s])/;
const delivery = /(?:\bETA\b|\b(?:SGP?|SINGAPORE)\b|\b\d{7}\b)/i;
const grade = /\b(?:VLSFO|LSFO|HSFO|LSMGO|MGO|IFO|MDO|LSMFO|ULSFO)\b/i;

// Only take obvious repeated vessel lines. In particular, don't count grades.
export function obviousBreaks(raw: string): number[] {
  const lines = sourceLines(raw);
  const orders = lines.filter(line => delivery.test(line.text) && grade.test(line.text));
  if (orders.length < 2 || orders.length > 60 || orders.length !== lines.filter(line => grade.test(line.text)).length) return [];
  const numbered = orders.every((line, i) => Number(listNumber.exec(line.text)?.[1]) === i + 1);
  if (!numbered && !orders.every(line => /^[^/]{2,100}\/+/.test(line.text))) return [];
  return orders.slice(1).map(line => line.at);
}

// The model can select only existing lines, not supply names, dates or quantities.
export function lineBreaks(raw: string, starts: unknown): number[] {
  const lines = sourceLines(raw);
  if (!Array.isArray(starts) || starts.length > 59 || starts.some((n,i) =>
    !Number.isSafeInteger(n) || n <= (i ? starts[i-1] : 1) || n > lines.length)) throw new Error('Invalid line selection');
  return starts.map(n => lines[n-1].at);
}

export function splitParts(raw: string, breaks: number[]) {
  return [0,...breaks].map((at,i) => raw.slice(at, breaks[i]));
}

export function splitOrderText(part: string) {
  return part.trim().replace(listNumber,'');
}
