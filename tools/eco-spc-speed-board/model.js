import { amendment, parts, token } from './enquiry.js';

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const key = /^[0-9a-f]{32}$/;
export const open = (item) => item.status === 'open' && Boolean(item.text);
export const pending = (item, ack) => item.event === 'amend' && item.eventRevision > (ack[item.id] || 0);
export const defaultOpening = 'Good day, please quote for the following enquiries.';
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

export function batch(items, ack, opening) {
  if (!items.length || items.some((item) => !open(item))) return '';
  const amended = items.find((item) => pending(item, ack));
  if (amended) {
    if (items.length !== 1) return '';
    return amendment(amended).message;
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
