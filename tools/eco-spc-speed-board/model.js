export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const key = /^[0-9a-f]{32}$/;
export const open = (item) => item.status === 'open' && Boolean(item.text);
export const pending = (item, ack) => item.event === 'amend' && item.eventRevision > (ack[item.id] || 0);
export const defaultOpening = 'Good day, please quote for the following enquiries.';
export const failure = { failed_before_send: 'FAILED TO SEND', manual_review: 'CHECK DELIVERY IN ECO' };
const grades = /^(HSFO|RMK|VLSFO|LSMGO)\b/;
const plain = (text) => text.replaceAll('*', '').trim();
const token = (text) =>
  plain(text)
    .toUpperCase()
    .replace(/[\s–—-]+/g, '');

function parts(text) {
  const [ship = '', date = '', ...rest] = text.split(/\s+\/\s+/);
  const identity = plain(ship).match(/^(.*?)\s+\((\d{7})\)$/);
  const fuels = new Map(),
    terms = [];
  for (const part of rest) {
    const grade = plain(part).match(grades)?.[0];
    if (grade) fuels.set(grade === 'RMK' ? 'HSFO' : grade, part);
    else terms.push(part);
  }
  return { ship, vessel: identity?.[1] || ship, imo: identity?.[2] || '', date, fuels, terms };
}

export function duplicates(items) {
  const labels = new Map(),
    groups = new Map();
  for (const item of items.filter(open)) {
    const p = parts(item.text);
    if (!p.imo) continue;
    const name = token(p.vessel),
      date = token(p.date),
      terms = p.terms.map(token).sort();
    const fuel = [...p.fuels.values()].map(token).sort();
    // Most specific matching group wins irrespective of feed order.
    const shapes = [
      [name, p.imo, date, terms, fuel],
      [name, p.imo, date, terms],
      [name, date, terms, fuel],
      [p.imo, date, terms, fuel],
    ];
    shapes.forEach((shape, priority) => {
      const group = JSON.stringify([priority, shape]);
      const members = groups.get(group) || [];
      members.push(item.id);
      groups.set(group, members);
    });
  }
  const warnings = ['DUPLICATE', 'DUP EX QTY', 'CHECK IMO', 'CHECK VSL NAME'];
  for (const [group, members] of groups)
    if (members.length > 1) {
      const priority = JSON.parse(group)[0];
      for (const id of members) labels.set(id, Math.min(priority, labels.get(id) ?? Infinity));
    }
  return new Map([...labels].map(([id, rank]) => [id, warnings[rank]]));
}

export function amendment(item) {
  const before = parts(item.previousText),
    after = parts(item.text);
  const changes = [],
    changed = new Set();
  function mark(label, part) {
    if (!changes.includes(label)) changes.push(label);
    if (part) changed.add(part);
  }
  if (item.previousText) {
    if (token(before.vessel) !== token(after.vessel)) mark('VESSEL NAME', after.ship);
    if (before.imo !== after.imo) mark('IMO', after.ship);
    if (token(before.date) !== token(after.date)) mark('DATE', after.date);
    for (const [grade, line] of after.fuels) {
      if (!before.fuels.has(grade)) mark('GRADE ADDED', line);
      else if (token(before.fuels.get(grade)) !== token(line)) {
        const quantities = (s) => plain(s).match(/([\d.,]+(?:\s*[-–]\s*[\d.,]+)?)\s*MT\b/i)?.[1];
        mark(quantities(before.fuels.get(grade)) !== quantities(line) ? 'QUANTITY' : 'SPECIFICATION', line);
      }
    }
    for (const grade of before.fuels.keys()) if (!after.fuels.has(grade)) mark('GRADE REMOVED');
    if (before.terms.join('/') !== after.terms.join('/')) {
      mark('REMARKS');
      for (const term of after.terms) if (!before.terms.includes(term)) changed.add(term);
    }
  }
  const segments = item.text.split(/\s+\/\s+/);
  const bold = (value) => '*' + plain(value) + '*';
  const marked = segments.map((part) => {
    if (!changed.has(part)) return plain(part);
    if (part === after.ship) {
      const vessel = token(before.vessel) === token(after.vessel) ? after.vessel : bold(after.vessel);
      const imo = before.imo === after.imo ? after.imo : bold(after.imo);
      return vessel + (imo ? ' (' + imo + ')' : '');
    }
    if (part === after.date) return 'SG ' + bold(after.date.replace(/^SG\s+/i, ''));
    const grade = plain(part).match(grades)?.[0];
    const prior = before.fuels.get(grade === 'RMK' ? 'HSFO' : grade);
    if (prior) {
      const pattern = /^(.*?)([\d.,]+(?:\s*[-–]\s*[\d.,]+)?\s*MT)$/i;
      const old = plain(prior).match(pattern),
        now = plain(part).match(pattern);
      if (now && old) {
        const prefix = now[1].trim();
        return (
          (old[1].trim() === prefix ? prefix : bold(prefix)) +
          ' ' +
          (old[2] === now[2] ? now[2] : bold(now[2]))
        );
      }
    }
    return bold(part);
  });
  return { heading: (changes.join(' / ') || 'ENQUIRY') + ' AMENDED', marked, text: marked.join(' / ') };
}

export function batch(items, ack, opening) {
  if (!items.length || items.some((item) => !open(item))) return '';
  const amended = items.find((item) => pending(item, ack));
  if (amended) {
    if (items.length !== 1) return '';
    const change = amendment(amended);
    return change.heading + '\n' + change.text;
  }
  const bodies = [...new Set(items.map((item) => item.text))];
  return [opening.trim(), ...bodies].filter(Boolean).join('\n\n');
}

export function supportsBoard(installed, required) {
  if (![installed, required].every((v) => /^\d+(?:\.\d+){1,3}$/.test(v))) return false;
  const a = installed.split('.').map(Number),
    b = required.split('.').map(Number);
  for (let i = 0; i < 4; i++) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference) return difference > 0;
  }
  return true;
}
export function validItem(i) {
  return (
    uuid.test(i?.id) &&
    key.test(i.key) &&
    Number.isInteger(i.revision) &&
    i.revision > 0 &&
    ['open', 'stem', 'cancelled', 'lost', 'postponed'].includes(i.status) &&
    ['created', 'amend', 'reoffer'].includes(i.event) &&
    Number.isInteger(i.eventRevision) &&
    typeof i.canReply === 'boolean' &&
    [i.text, i.previousText, i.buyerTrader].every((s) => typeof s === 'string' && s.length <= 3000) &&
    Number.isFinite(Date.parse(i.createdAt)) &&
    Number.isFinite(Date.parse(i.updatedAt))
  );
}

export function verifiedQuote(data, now = Date.now()) {
  const q = data?.crude,
    quoteTime = Date.parse(q?.updatedAt);
  if (
    !q ||
    q.source !== 'ICE' ||
    q.verified !== true ||
    !/^[A-Z][a-z]{2}\d{2}$/.test(q.contract) ||
    ![q.price, q.change, q.changePercent].every(Number.isFinite) ||
    q.price < 20 ||
    q.price > 250 ||
    !Number.isFinite(quoteTime) ||
    now - quoteTime > 3600000 ||
    quoteTime - now > 300000 ||
    q.delayedMinutes < 15 ||
    !Number.isFinite(q.delayedMinutes) ||
    !Array.isArray(q.points) ||
    q.points.length < 2 ||
    q.points.length > 2000 ||
    !q.points.every((n) => Number.isFinite(n) && n > 0)
  )
    return null;
  return q;
}
