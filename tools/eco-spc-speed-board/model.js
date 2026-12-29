import { amendment, parts, quantityKey } from './enquiry.js';

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const key = /^[0-9a-f]{32}$/;
export const open = (item) => item.status === 'open' && Boolean(item.text);
export const pending = (item, ack) => item.event === 'amend' && item.eventRevision > (ack[item.id] || 0);
export const defaultOpening = 'Good day, please quote for the following enquiries.';
// Only an opaque email identity from ECO can group open enquiries. Closed rows
// stay below the divider and a hidden row is never part of a drag.
export function feedGroups(items) {
  const groups = new Map();
  for (const item of items) {
    if (!item.batchId || item.status !== 'open') continue;
    if (!groups.has(item.batchId)) groups.set(item.batchId, []);
    groups.get(item.batchId).push(item);
  }
  return items.flatMap(item => {
    const rows = item.status === 'open' && groups.get(item.batchId);
    if (!rows || rows.length < 3) return [[item]];
    return rows[0] === item ? [[...rows].sort((a,b) => a.batchPosition - b.batchPosition)] : [];
  });
}

export function batchTitle(rows) {
  const names = rows.map(row => parts(row.text).vessel.trim().split(/\s+/)[0]);
  const label = names[0] && names.every(name => name === names[0]) ? names[0] : 'BATCH';
  return label + ' · SG · ' + rows.length + ' ENQUIRIES';
}

// An explicit selection must have one server-verified owner and destination.
// Older feeds can quote only one original batch, as before.
export function canQuote(rows) {
  const first = rows[0];
  if (!rows.length || rows.length > 60 || !rows.every(row => open(row) && row.canReply)) return false;
  if (rows.length === 1) return true;
  if (new Set(rows.map(row => row.id)).size !== rows.length) return false;
  const sameBatch = uuid.test(first.batchId) && rows.every(row => row.batchId === first.batchId);
  if (sameBatch && new Set(rows.map(row => row.batchPosition)).size !== rows.length) return false;
  if (rows.every(row => row.replyScope === undefined)) return sameBatch;
  return key.test(first.replyScope) && rows.every(row => row.replyScope === first.replyScope);
}

export function replyDraft(rows) {
  if (!canQuote(rows)) return '';
  const ordered = rows[0].batchId && rows.every(row => row.batchId === rows[0].batchId)
    ? [...rows].sort((a, b) => a.batchPosition - b.batchPosition) : rows;
  return ordered
    .map(row => row.text.replaceAll('*', '').trim()).join('\n') + '\n\n';
}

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

export { supportsBoard } from './version.js';
export function validItem(i) {
  return (
    uuid.test(i?.id) &&
    (i.batchId === undefined || (uuid.test(i.batchId) && Number.isInteger(i.batchPosition) &&
      i.batchPosition >= 1 && i.batchPosition <= 60)) &&
    key.test(i.key) &&
    (i.replyScope === undefined || key.test(i.replyScope)) &&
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
