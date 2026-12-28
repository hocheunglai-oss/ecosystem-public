import { useCallback, useEffect, useRef, useState } from 'react';
import type { SpcGroups, CommercialEnquiry, CommercialEnquiryScope, CommercialEnquirySummary } from '../shared/commercialEnquiries';
import { isLostRecordSummary } from '../shared/commercialEnquiries';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';

const pendingDelivery = (item: CommercialEnquirySummary) =>
  (item.queue?.delivery && ['queued', 'claimed', 'sending'].includes(item.queue.delivery)) ||
  [item.queue?.alert?.email, item.queue?.alert?.whatsapp].some(state => state === 'pending' || state === 'sending');

export function useCommercialEnquiries(owner: string, enabled: boolean, scope: CommercialEnquiryScope = 'workbench', search = '') {
  const [rows, setRows] = useState<CommercialEnquirySummary[]>([]);
  const [spcGroups, setSpcGroups] = useState<SpcGroups>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const epoch = useRef(0);
  const loadedPages = useRef(1);
  const active = useRef({ owner, enabled, scope });
  active.current = { owner, enabled, scope };
  const controller = useRef<AbortController | null>(null);
  const load = useCallback(async (next?: string) => {
    if (!enabled) return;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    const request = ++epoch.current;
    setBusy(true); setError('');
    try {
      // Rebuild the expanded window with fresh cursors. Commit only after
      // all pages succeed so a partial refresh cannot truncate the list.
      const depth = next ? 1 : loadedPages.current;
      const fresh = new Map<string, CommercialEnquirySummary>();
      let after = next;
      let pages = 0;
      do {
        const result = await commercialEnquiryApi.page(owner, scope, after, abort.signal, { search });
        if (request !== epoch.current || !active.current.enabled || active.current.owner !== owner || active.current.scope !== scope) return;
        if (!after) setSpcGroups(result.spcGroups);
        for (const item of result.items) fresh.set(item.id, item);
        after = result.nextCursor ?? undefined;
        pages++;
      } while (after && pages < depth);
      loadedPages.current = next ? loadedPages.current + 1 : pages;
      const items = [...fresh.values()];
      setRows(current => next ? [...current, ...items.filter(item => !current.some(row => row.id === item.id))] : items);
      setCursor(after ?? null);
    } catch (error) {
      if (request === epoch.current && !abort.signal.aborted) setError(error instanceof Error ? error.message : 'Enquiries are unavailable.');
    } finally {
      if (controller.current === abort) controller.current = null;
      if (request === epoch.current && !abort.signal.aborted) setBusy(false);
    }
  }, [enabled, owner, scope, search]);
  useEffect(() => {
    loadedPages.current = 1;
    setSpcGroups(undefined);
    setRows([]); setCursor(null); setError('');
    setBusy(enabled);
    let timer: number | undefined;
    if (enabled && search) timer = window.setTimeout(() => void load(), 180);
    else if (enabled) void load();
    return () => { clearTimeout(timer); epoch.current++; controller.current?.abort(); };
  }, [load, enabled, search]);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => { if (!document.hidden && !controller.current) void load(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => { window.removeEventListener('focus', refresh); window.removeEventListener('online', refresh); };
  }, [enabled, load]);

  // Refresh just the in-flight deliveries. Never replace an expanded list or
  // move its cursor when a dispatcher acknowledges a job on another page.
  const pendingIds = rows.filter(pendingDelivery).map(row => row.id).join(',');
  useEffect(() => {
    if (!enabled || scope !== 'workbench' || !pendingIds) return;
    const ids = pendingIds.split(',');
    const abort = new AbortController();
    let polling = false;
    async function refreshDelivery() {
      if (document.hidden || controller.current || polling) return;
      polling = true;
      const request = epoch.current;
      const latest = new Map<string, CommercialEnquirySummary>();
      try {
        for (let i = 0; i < ids.length; i += 25) {
          try {
            const page = await commercialEnquiryApi.page(owner, 'workbench', undefined, abort.signal, { ids: ids.slice(i, i + 25) });
            for (const row of page.items) latest.set(row.id, row);
          } catch {
            // Leave a failed batch pending for the next tick. Keep checking the rest.
          }
          if (abort.signal.aborted || epoch.current !== request) return;
        }
        // Merge once so completing one batch cannot cancel the next pending read.
        if (latest.size) setRows(current => current.map(row => {
          const update = latest.get(row.id);
          return pendingDelivery(row) && update?.ownerId === owner && update.revision === row.revision && update.queue
            ? { ...row, queue: update.queue, batchCanResend: update.batchCanResend } : row;
        }));
      } finally {
        polling = false;
      }
    }
    const timer = setInterval(refreshDelivery, 4000);
    const options = { signal: abort.signal };
    window.addEventListener('online', refreshDelivery, options);
    document.addEventListener('visibilitychange', refreshDelivery, options);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [enabled, owner, scope, pendingIds]);
  function accept(item: CommercialEnquiry) {
    if (!active.current.enabled || active.current.scope === 'lost-records' || item.ownerId !== active.current.owner) return;
    if (active.current.scope === 'singapore' && !item.queue) return;
    setRows(current => {
      if (current.some(row => row.id === item.id && row.revision > item.revision)) return current;
      const rows = current.filter(row => row.id !== item.id).map(row =>
        item.batchId && row.batchId === item.batchId && item.status === 'confirmed'
          ? { ...row, batchCanResend: item.batchCanResend } : row);
      const active = item.outcome !== 'lost' && item.outcome !== 'cancelled';
      return (scope === 'lost' ? item.outcome === 'lost' : active) ? [item, ...rows] : rows;
    });
  }
  return { spcGroups: enabled ? spcGroups : undefined, rows: enabled ? rows.filter(item => scope === 'lost-records' ? isLostRecordSummary(item) : item.ownerId === owner) : [], cursor: enabled ? cursor : null, busy, error,
    remove: (id: string) => setRows(current => current.filter(row => row.id !== id)),
    reload: () => load(), more: () => cursor ? load(cursor) : Promise.resolve(), accept };
}
