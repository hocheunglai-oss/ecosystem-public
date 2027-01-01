import { useCallback, useEffect, useState } from 'react';
import { Check, Send, TriangleAlert } from 'lucide-react';
import { deliveryLabel, type SentBatchRow, type SentBatchWrite } from '../shared/commercialEnquiries';
import { useFixtureData, useFixtureWrite } from './FixtureDialogs';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { Modal } from './ui';
import { useMobileInterface } from './mobile';

const canCancel = (row: SentBatchRow) => ['sent', 'failed_before_send', 'manual_review'].includes(row.queue?.delivery ?? '');
const pending = (row: SentBatchRow) => ['queued', 'claimed', 'sending'].includes(row.queue?.delivery ?? '');

export default function SentBatchDialog({ owner, batchId, initialAction, onClose, onComplete }: {
  initialAction?: SentBatchWrite['action']; owner: string; batchId: string; onClose: () => void; onComplete: (write: Omit<SentBatchWrite, 'requestId'>) => void;
}) {
  const { data: rows = [], error: readError, retry: reload } = useFixtureData(useCallback(
    signal => commercialEnquiryApi.sentBatch(owner, batchId, signal), [owner, batchId]));
  const { busy, save, error: writeError, clearError } = useFixtureWrite();
  const mobile = useMobileInterface();
  const error = readError || writeError;
  const [action, setAction] = useState(initialAction);
  const [excluded, setExcluded] = useState<string[]>([]);
  useEffect(() => {
    if (action || !rows.some(pending)) return;
    const timer = window.setTimeout(reload, 8000);
    return () => window.clearTimeout(timer);
  }, [action, rows, reload]);

  const retry = rows.filter(row => row.canResend);
  const cancel = rows.filter(canCancel);
  const resending = action === 'retry-batch';
  const visible = !action ? rows : resending ? retry : cancel;
  // Delivery may have changed since the group header was displayed.
  useEffect(() => {
    if (rows.length && !visible.length && action) setAction(undefined);
  }, [rows.length, visible.length, action]);
  const selected = visible.filter(row => !excluded.includes(row.id));
  const mixedGroups = resending && selected.some(row => row.queue?.spcDestination !== selected[0].queue?.spcDestination);
  const disabled = busy || !!readError || !selected.length || mixedGroups;
  function reset() {
    clearError(); setExcluded([]); setAction(undefined); reload();
  }
  function confirm() {
    if (!action || disabled) return;
    const input = { action, batchId, dataMode: 'live' as const,
      items: selected.map(({ id, revision, queue }) => ({ id, expectedRevision: revision,
        ...(resending && queue?.delivery === 'manual_review' && { unconfirmed: true as const }) })) };
    return save(input, write => commercialEnquiryApi.writeBatch(write), () => onComplete(input));
  }
  return <Modal wide={mobile} title={!action ? 'SENT ENQUIRIES' : resending ? 'BULK RESEND' : 'BULK CANCEL'}
    onClose={() => { if (!busy) onClose(); }}>
    <div className="email-batch sent-batch">
      {!rows.length && !error && <p role="status">Loading enquiries...</p>}
      {!!rows.length && <>
        <div className="email-batch-rows">
          {visible.map(row => {
            const delivery = row.queue!.delivery;
            const Icon = delivery === 'sent' ? Check : pending(row) ? Send : TriangleAlert;
            return <label className="sent-batch-row" key={row.id} data-delivery={delivery}>
              {action && <input type="checkbox" aria-label={row.vessel + ' ' + row.imo} disabled={busy}
                checked={!excluded.includes(row.id)} onChange={event => setExcluded(event.target.checked
                  ? excluded.filter(id => id !== row.id) : [...excluded, row.id])} />}
              <span><strong>{row.vessel} ({row.imo})</strong> / SG {row.eta} / {row.products.map(p => p.grade + ' ' + p.quantityText + ' MT').join(' / ')}</span>
              <strong className="sent-batch-state"><Icon size={16} aria-hidden="true" />{deliveryLabel(row.queue!)}</strong>
            </label>;
          })}
        </div>
        <div className="email-batch-foot">
          {mixedGroups && <span role="alert">Select one SPC group at a time.</span>}
          {action ? <>
            <button type="button" className="button secondary" disabled={busy} onClick={reset}>BACK</button>
            <button type="button" className={resending ? 'button primary' : 'button danger'}
              disabled={disabled} onClick={() => void confirm()}>
              {resending ? 'CONFIRM RESEND' : 'CONFIRM CANCEL'} ({selected.length})
            </button>
          </> : <>
            <button type="button" className="button danger" disabled={!!error || !cancel.length}
              onClick={() => setAction('cancel-batch')}>BULK CANCEL ({cancel.length})</button>
            <button type="button" className="button primary" disabled={!!error || !retry.length}
              onClick={() => setAction('retry-batch')}>BULK RESEND ({retry.length})</button>
          </>}
        </div>
      </>}
      {error && <div role="alert">{error} <button type="button" className="button secondary" disabled={busy} onClick={reset}>REFRESH</button></div>}
    </div>
  </Modal>;
}
