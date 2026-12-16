import { amendment, parts, quantityKey } from './enquiry.js';

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const key = /^[0-9a-f]{32}$/;
export const open = (item) => item.status === 'open' && Boolean(item.text);
export const pending = (item, ack) => item.event === 'amend' && item.eventRevision > (ack[item.id] || 0);
export const defaultOpening = 'Good day, please quote for the following enquiries.';
export function duplicates(items) {
  const labels = new Map();
  const vessels = new Map();
  for (const item of items.filter(open)) {
    const { imo, fuels } = parts(item.text);
    const key = quantityKey(fuels);
    if (!imo || !key) continue;
    const groups = vessels.get(imo) ?? new Map();
    const ids = groups.get(key) ?? [];
    ids.push(item.id);
    groups.set(key, ids);
    vessels.set(imo, groups);
  }
  for (const groups of vessels.values()) {
    for (const ids of groups.values()) {
      if (ids.length === 1 && groups.size === 1) continue;
      for (const id of ids) labels.set(id, ids.length > 1 ? 'DUP-EXACT' : 'DUP-PARTIAL');
    }
  }
  return labels;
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
