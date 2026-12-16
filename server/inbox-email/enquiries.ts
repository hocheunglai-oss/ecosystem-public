import { normalizeIndexedEnquiryPort, findEnquiryPortsInText } from '../../src/vendor/fcuno/lib/enquiryPortIndex.ts';
import { extractEnquiryPort } from '../../src/vendor/fcuno/lib/enquiryWorksheetParser.ts';
import { normalizeEnquiryLabels } from '../../src/lib/parser.ts';
import { parseProductQuantity } from '../../shared/productQuantity.ts';
import { EmailSyncError } from './config.ts';

const stageOnePorts = ['Singapore'];
const grade = /\b(?:HSFO|HFO|IFO|VLSFO|VSLFO|LSFO|LSMFO|LSMGO|MGO|LSGO|MDO|DMA|DMB|RMK)(?=\b|\d)/i;
const vesselLabel = /^(?:vessel(?:\s+name)?\b|name of vessel\b|ship name\b|m[./]?v[. :]|m[./]?t[. :](?=[a-z])|船名)/i;
const portLabel = /^(?:(?:bunker(?:ing)?|supply|delivery|demand)\s+)?(?:port(?:\s*\/\s*berth)?|location|position|place|港口|地[点點])\s*[:：=]\s*(.*)$/i;
const listMarker = /^(?:[-*•]|\(?\d{1,2}[.)])\s+/;
const quoteBoundary = /^(?:-{2,}\s*(?:original message|forwarded message)\s*-{2,}|on .{1,500}wrote:|begin forwarded message:|from:\s*.+|发件人[：:].*)$/im;
const footer = /^(?:kind regards|best regards|regards|sent from my|disclaimer:|this (?:e-?mail|message) and any associated files)\b/im;

function latestRequest(text: string, subject: string) {
  const sections = text.replace(/\r\n?/g, '\n').replace(/^ *>.*$/gm, '').split(quoteBoundary);
  // A staff forward can have an empty cover. Stop at the first actual request,
  // including a non-Singapore one, before applying the port filter.
  for (const [i, section] of sections.entries()) {
    const body = section.replace(/^(?:sent|to|cc|subject|sensitivity):.*$/gim, '')
      .split(footer, 1)[0].replace(/^[ \n]+|[ \n]+$/g, '');
    if (grade.test(body) || /\b(?:vessel|eta|port)\s*[:：]/i.test(body)) return body;
    if ((i === 0 && /^\s*re\s*:/i.test(subject)) || /^subject:\s*re\s*:/im.test(section)) return '';
    if (sections.length === 1) return body;
  }
  return '';
}

function canonical(value: string, ports: string[]) {
  return normalizeIndexedEnquiryPort(value.replace(/^SGSIN$/i, 'Singapore'), { portNames: ports, includeShortAliases: true });
}

type Columns = { vessel: number; port: number; date: number; imo: number; grade: number; amount: number; products: number[] };

function columnMap(cells: string[]): Columns | null {
  const index = (test: RegExp) => cells.findIndex(cell => test.test(cell));
  const vessel = index(/^(?:vessel|ship|name of vessel)\b/i), port = index(/^(?:(?:bunker|delivery)\s+)?port\b/i);
  const date = index(/^(?:ETA|date|delivery date|window)\b/i);
  if (Math.min(vessel, port, date) < 0) return null;
  return { vessel, port, date, imo: index(/^imo\b/i), grade: index(/^(?:grade|fuel|product|spec)\b/i),
    amount: index(/^(?:q(?:uan)?t(?:t?y|ity)|amount|volume|mts?)\b/i),
    products: cells.flatMap((cell, i) => grade.test(cell) ? [i] : []) };
}

// Plain alternatives of Outlook tables can put each cell in a separate paragraph.
// Require the complete five-field sequence; never fill down a missing port or amount.
function unfoldRows(source: string, ports: string[]) {
  const lines = source.split('\n').map(line => line.replace(/^ +| +$/g, '')).filter(Boolean);
  if (lines.length > 2500) throw new EmailSyncError('response_oversized');
  const rows: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const name = lines[i];
    if (i + 4 < lines.length && !name.includes('\t') && !vesselLabel.test(name) && !grade.test(name) &&
        /^\d{1,2}[. -][a-z]{3,9}$/i.test(lines[i+2]) && parseProductQuantity(lines[i+3]) &&
        grade.test(lines[i+4]) && canonical(lines[i+1], ports)) {
      rows.push(lines.slice(i, i+5).join('\t'));
      i += 4;
    } else rows.push(name);
  }
  return rows;
}

function tableRows(lines: string[], ports: string[]) {
  const groups = new Map<string, {header:string; fuels:Set<string>; details:Set<string>}>();
  const other: string[] = [];
  let layout: Columns | null = null, titles: string[] = [];
  let table = false;
  for (const line of lines) {
    const cells = line.split('\t').map(cell => cell.trim());
    if (cells.length < 4) { other.push(line); layout = null; titles = []; continue; }
    table = true;
    const header = columnMap(cells);
    if (header) { layout = header; titles = cells; continue; }
    // Headerless five-column quote tables can end with either amount/grade or grade/amount.
    const cols = layout ?? { vessel:0, port:1, date:2, imo:-1, grade:grade.test(cells[3])?3:4, amount:grade.test(cells[3])?4:3, products:[] };
    const name = cells[cols.vessel], port = canonical(cells[cols.port] || '', ports), date = cells[cols.date];
    const imo = cells[cols.imo] || '';
    if (!name || !port || !ports.includes(port) || !date || (imo && !/^\d{7}$/.test(imo))) continue;
    const products = cols.products.length ? cols.products.map(i => [titles[i], cells[i]]) : [[cells[cols.grade], cells[cols.amount]]];
    const fuels = products.filter(([, amount]) => amount && !/^(?:nil|n\/a|-|0)$/i.test(amount));
    if (fuels.some(([fuel, amount]) => !fuel || !grade.test(fuel) || !parseProductQuantity(amount))) continue;
    if (!fuels.length) continue;
    const key = JSON.stringify([name.toUpperCase(), imo, port, date.toUpperCase()]);
    const group = groups.get(key) ?? {
      header: ['VESSEL: ' + name, ...(imo ? ['IMO: ' + imo] : []), 'PORT: ' + port, 'ETA: ' + date].join('\n'),
      fuels: new Set<string>(), details: new Set<string>(),
    };
    // The amount header or a separate unit column can be the only evidence
    // that a bare number is NOT metric tonnes. Keep it on the fuel line.
    const unit = titles.findIndex(title => /^(?:units?|uom|unit of measure)\b/i.test(title));
    const descriptors = [titles[cols.amount], cells[unit]].filter(Boolean);
    // A spaced slash starts a new quantity segment in ECO.
    const suffix = descriptors.length ? ' [' + descriptors.join('; ').replace(/\s+\/\s+/g, '/') + ']' : '';
    for (const [fuel, amount] of fuels) group.fuels.add(fuel + ': ' + amount + suffix);
    const used = new Set([cols.vessel, cols.imo, cols.port, cols.date, cols.grade, cols.amount, ...cols.products]);
    cells.forEach((value, i) => {
      if (value && !used.has(i)) group.details.add((titles[i] ? titles[i] + ': ' : '') + value);
    });
    groups.set(key, group);
  }
  return { rows: Array.from(groups.values(), group => [group.header, ...group.fuels, ...group.details].join('\n')), other, table };
}

const datedOrder = /^[\p{L}][\p{L}\d .'-]{1,64}\s+\d{1,2}(?:\s*-\s*\d{1,2})?[. -]?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/iu;

function textBlocks(source: string[], ports: string[]) {
  // A semicolon can separate either orders or grades. Only start another
  // order if the next fragment has its own vessel or order heading.
  const lines = source.flatMap(line => line.split(/[;；|]\s*(?=[\p{L}\d(])/u)).map(s => s.trim()).filter(Boolean);
  if (lines.length > 2500) throw new EmailSyncError('response_oversized');
  const heading = lines[0]?.match(portLabel) ?? lines[0]?.match(/^please quote (?:the following )?(?:for|at|in) (.+?)[:.]?$/i);
  const shared = heading && (vesselLabel.test(lines[1]) || listMarker.test(lines[1])) ? canonical(heading[1], ports) : '';
  if (shared) lines.shift();
  const blocks: string[][] = [];
  let current: string[] = [], hasVessel = false, hasFuel = false;
  for (const [i, original] of lines.entries()) {
    const line = original.trim().replace(listMarker, '');
    const starts = vesselLabel.test(line);
    const fuel = grade.test(line);
    const compact = fuel && /^[^/:]{2,65}\s*\/\s*.+\//.test(line) && !grade.test(line.split('/')[0]);
    const next = lines[i + 1]?.trim() || '';
    const nameBeforePort = !starts && !fuel && !/^(?:thanks?|dear|please|hello|hi|good day|regards)\b/i.test(line) &&
      /^[\p{L}][\p{L}\d .'-]{1,64}$/u.test(line) &&
      (portLabel.test(next) || /^eta\b/i.test(next) || canonical(next, ports)) && !canonical(line, ports);
    const oneLine = fuel && (/^[\p{L}][\p{L}\d .'-]{1,64}(?:,|\s+eta\b)/iu.test(line) || datedOrder.test(line)) &&
      !grade.test(line.split(/,|\beta\b|\d/i)[0]);
    const numbered = listMarker.test(original.trim()) && fuel && !grade.test(line.split(/\s+/)[0]);
    if ((starts && (hasVessel || hasFuel)) || (hasFuel && (compact || numbered || oneLine || nameBeforePort))) {
      blocks.push(current);
      current = []; hasVessel = hasFuel = false;
    }
    hasVessel ||= starts;
    hasFuel ||= fuel;
    current.push(nameBeforePort && !hasVessel && !current.length ? 'VESSEL: ' + line : line);
  }
  blocks.push(current);
  return blocks.map(block => {
    const text = block.join('\n').trim();
    // Only an explicit list heading may supply a common port. Never borrow
    // the previous vessel's destination or override a per-vessel location.
    if (!shared || !text || block.some(line => portLabel.test(line)) ||
        findEnquiryPortsInText(text, {portNames:ports,includeShortAliases:true}).length) return text;
    const simple = block.every((line,i) => i === 0 ? vesselLabel.test(line) || datedOrder.test(line) :
      /^(?:imo|eta|delivery date)\b/i.test(line) || line.search(grade) === 0);
    return simple ? 'PORT: ' + shared + '\n' + text : text;
  }).filter(Boolean);
}

function deliveryPort(text: string, ports: string[]) {
  const source = normalizeEnquiryLabels(text);
  const lines = source.split('\n').map(x => x.trim()).filter(Boolean);
  const labelled = lines.flatMap((line, i) => {
    const match = line.match(portLabel);
    return match ? [match[1] || lines[i + 1] || ''] : [];
  });
  if (labelled.length) {
    const values = new Set(labelled.map(label => {
      const exact = canonical(label, ports);
      if (exact) return exact;
      const value = label.replace(/\s+(?:anchorage|opl|eta\b.*|\d{1,2}\s*[-./ ]?\s*[a-z]{3,9})$/i, '');
      return canonical(value, ports);
    }));
    return values.size === 1 ? [...values][0] : '';
  }
  const evidence = lines.filter(line => !/^(?:buyer|account|company|address|agent|remarks?|sender|tel|fax|email)\s*:/i.test(line));
  if (evidence.some(line => /\b(?:or|alternatively|versus|vs)\b/i.test(line) && findEnquiryPortsInText(line, {portNames:ports,includeShortAliases:true}).length)) return '';
  const matched = findEnquiryPortsInText(evidence.join('\n'), { portNames: ports, includeShortAliases:true });
  if (matched.length > 1) return '';
  const port = canonical(extractEnquiryPort(evidence.join('\n'), { portNames: ports }), ports);
  // A vessel named for a port is not evidence of its delivery location.
  if (port && !evidence.some(line => findEnquiryPortsInText(
    vesselLabel.test(line) ? line.replace(/^.*?(?=\/\s|,|\beta\b|$)/i, '') : line,
    {portNames:ports,includeShortAliases:true}).includes(port))) return '';
  return port;
}

function formText(block: string) {
  const text = block.replace(/\bSGSIN\b/gi, 'Singapore');
  if (!/^Port\s*\/\s*Berth\s*:/im.test(text)) return text;
  // This form's dotted day.month. ordinal range shares a final year. Leave
  // other numeric formats intact for the parser's ambiguous-date warning.
  const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
  return text.split('\n').filter(line => !(grade.test(line) && /:\s*nil$/i.test(line))).join('\n')
    .replace(/^Port\s*\/\s*Berth\s*:/gim, 'PORT:')
    .replace(/^Delivery Date\s*\/\s*ETA\s*\/\s*ETS\s*:\s*(\d{1,2})\.(\d{1,2})\.\s*-\s*(\d{1,2})\.(\d{1,2})\.(\d{4})\b/gim,
      (original, d1, m1, d2, m2, year) => {
        if (!months[m1-1] || !months[m2-1] || Number(m1)>Number(m2)) return original;
        return 'ETA: ' + d1 + ' ' + months[m1-1] + ' ' + year + ' - ' + d2 + ' ' + months[m2-1] + ' ' + year;
      });
}

/** One independent review item per order. Port policy is separate from extraction for Stage 2. */
export function emailEnquiries(body: string, documents: string[] = [], subject = '', enabledPorts = stageOnePorts): string[] {
  const ports = enabledPorts.map(value => canonical(value, enabledPorts)).filter(Boolean);
  const requests = new Set<string>();
  for (const [i, source] of [body, ...documents].entries()) {
    const latest = latestRequest(source, i ? '' : subject);
    const {rows,other,table} = tableRows(unfoldRows(latest, ports), ports);
    for (const row of rows) requests.add(row);
    const blocks = textBlocks(other, ports);
    if (blocks.length > 60) throw new EmailSyncError('response_oversized');
    for (const block of blocks) {
      if (!grade.test(block) && (table || blocks.length > 1 || documents.length)) continue;
      const text = formText(block);
      if (!ports.includes(deliveryPort(text, ports))) continue;
      requests.add(text === body.trim() && !documents.length && !rows.length ? body : text);
    }
  }
  const items = [...requests];
  if (items.length > 60 || items.some(text => Buffer.byteLength(text)>20000) ||
      items.reduce((n,text)=>n+Buffer.byteLength(text),0)>120000) throw new EmailSyncError('response_oversized');
  return items;
}
