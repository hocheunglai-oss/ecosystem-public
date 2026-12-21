import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Pencil, Send, Sparkles } from 'lucide-react';
import { type CommercialEnquiryMutation, type EmailBatchWrite } from '../shared/commercialEnquiries';
import { combinedSingaporeMessage, formatSingaporeMessage } from '../shared/singaporeMessage';
import { batchDraft, batchFields, batchProblem, outbound, suggestImo, vesselAndImo, vesselKey, type BatchDraft, type BatchLookups } from './lib/emailBatch';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { useDemo } from './store';
import { Modal } from './ui';
import { useSubmission } from './FixtureDialogs';

export default function EmailBatchDialog({ batchId, lookups, onClose, onComplete }: {
  batchId: string;
  lookups: BatchLookups;
  onClose: () => void;
  onComplete: (write: EmailBatchWrite, editId?: string) => void;
}) {
  const { actor, state } = useDemo();
  const [rows, setRows] = useState<BatchDraft[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const submission = useSubmission();
  const controller = useRef<AbortController | null>(null);
  const ports = useRef(state.ports);
  useEffect(() => {
    const run = new AbortController();
    controller.current = run;
    void commercialEnquiryApi.batch(actor.id, batchId, run.signal).then(items => {
      if (run.signal.aborted) return;
      const cached = lookups.results.get(batchId);
      setRows(items.map(item => {
        const row = batchDraft(item, ports.current);
        return row.reviewed.imo.trim() ? row : { ...row, ...cached?.get(vesselKey(row.reviewed.vessel)) };
      }));
    }).catch(failure => { if (!run.signal.aborted) setError(failure.message); });
    return () => run.abort();
  }, [actor.id, batchId, lookups]);

  const issues = rows.map(batchProblem);
  const incomplete = issues.filter(Boolean).length;
  const locked = busy || rows.length < 2;
  const message = incomplete ? '' : combinedSingaporeMessage(rows.map(outbound));
  const names = [...new Set(rows.filter(row => !row.reviewed.imo.trim() && !row.suggestion)
    .map(row => vesselKey(row.reviewed.vessel)).filter(Boolean))];

  async function lookup(targets: string[]) {
    if (progress || busy || !targets.length) return;
    setError('');
    const signal = controller.current!.signal;
    let completed = 0;
    const queue = [...targets];
    const { starts, results } = lookups;
    const cached = results.get(batchId) ?? new Map();
    results.set(batchId, cached);
    async function worker() {
      while (queue.length && !signal.aborted) {
        // Stay within the parser's ten-requests-per-minute allowance.
        while (starts.length && Date.now() - starts[0] >= 61000) starts.shift();
        if (starts.length >= 10) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          continue;
        }
        const vessel = queue.shift()!;
        starts.push(Date.now());
        let lookupError = 'No verified match';
        const suggestion = await suggestImo(vessel, signal).catch(() => { lookupError = 'Lookup unavailable'; return undefined; });
        if (signal.aborted) return;
        const result = suggestion ? { suggestion, lookupError: '' } : { lookupError };
        if (lookupError !== 'Lookup unavailable') cached.set(vessel, result);
        else cached.delete(vessel);
        setRows(current => current.map(row => vesselKey(row.reviewed.vessel) !== vessel || row.reviewed.imo.trim()
          ? row : { ...row, ...result }));
        setProgress(++completed + ' / ' + targets.length);
      }
    }
    setProgress('0 / ' + targets.length);
    await Promise.all([worker(), worker()]);
    if (!signal.aborted) setProgress('');
  }
  function edit(id: string, changes: { imo: string } | { vessel: string }) {
    setDirty(true);
    setRows(current => current.map(row => row.id === id ? batchFields(row, changes) : row));
  }
  async function submit(send: boolean, editId?: string) {
    if (locked || progress || (send && !message)) return;
    const items: CommercialEnquiryMutation[] = rows.map(({id, requestId, source, workingText, expectedRevision, reviewed}) => ({
      dataMode: 'live', id, requestId, source, workingText, expectedRevision, reviewed, action: send ? 'confirm' : 'save',
    }));
    const body = { batchId, dataMode: 'live' as const, action: send ? 'confirm-batch' as const : 'save-batch' as const, items };
    const write = { ...body, requestId: submission(body) };
    setBusy(true); setError('');
    const signal = controller.current!.signal;
    try {
      await commercialEnquiryApi.writeBatch(write, signal);
      if (!signal.aborted) onComplete(write, editId);
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : 'Check the batch before retrying.');
    } finally { if (!signal.aborted) setBusy(false); }
  }
  return <Modal title="REVIEW EMAIL BATCH"
    onClose={() => { if (!busy) dirty ? setDiscard(true) : onClose(); }}>
    <div className="email-batch">
      {!rows.length && !error && <p role="status">Loading enquiries...</p>}
      {rows.length > 0 && <>
        <div className="email-batch-bar">
          <strong>{rows.length - incomplete} / {rows.length} READY</strong>
          {rows.length > 1 && <button type="button" className="button secondary" onClick={() => void lookup(names)} disabled={!names.length || !!progress || busy}>
            <Sparkles size={15} />{progress || 'BULK IMO LOOKUP'}</button>}
        </div>
        <div className="email-batch-rows">
          {rows.map((row, index) => {
            const r = row.reviewed;
            const details = (formatSingaporeMessage(outbound(row)) || r.formattedText).split(' / ').slice(1).join(' / ');
            const url = row.suggestion?.url || 'https://www.google.com/search?q=' + encodeURIComponent(r.vessel + ' vessel IMO ' + r.imo);
            const noMatch = row.lookupError === 'No verified match';
            return <div key={row.id} className="email-batch-line">
              <div className="email-batch-summary">
                <input id={row.id} aria-label={'Vessel ' + (index + 1)}
                  aria-invalid={noMatch}
                  value={r.vessel} maxLength={500} placeholder="VESSEL" disabled={locked}
                  onPaste={event => {
                    const pair = vesselAndImo(event.clipboardData.getData('text/plain'));
                    if (!pair) return;
                    event.preventDefault();
                    edit(row.id, pair);
                  }}
                  onChange={event => edit(row.id, { vessel: event.target.value })} />
                <span>{details}</span>
                {rows.length >= 2 && <button type="button" className="icon-button" disabled={busy || !!progress}
                  aria-label={'Save drafts and edit ' + r.vessel}
                  onClick={() => void submit(false, row.id)}><Pencil size={16} /></button>}
              </div>
              <div className="email-batch-imo">
                <input aria-label={'IMO ' + (index + 1) + ' ' + r.vessel} inputMode="numeric" maxLength={7}
                  disabled={locked} placeholder="IMO" value={r.imo}
                  onChange={event => edit(row.id, { imo: event.target.value })} />
                {r.vessel && <a className="icon-button" title="Check IMO" aria-label={'Check IMO for ' + r.vessel}
                  href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} /></a>}
              </div>
              <div className="email-batch-status">
                {row.suggestion ? <button className="button secondary" type="button" disabled={busy}
                  onClick={() => edit(row.id, { imo: row.suggestion!.value })}>CONFIRM {row.suggestion.value}</button>
                : !noMatch && issues[index] === 'Check IMO' && !r.imo.trim()
                  ? <button type="button" className="button secondary" disabled={busy || !!progress}
                    aria-label={'Look up IMO for ' + r.vessel}
                    onClick={() => void lookup([vesselKey(r.vessel)])}>{row.lookupError ? 'RETRY' : 'LOOK UP IMO'}</button>
                : <label htmlFor={noMatch ? row.id : undefined} className={issues[index] ? 'batch-warning' : ''}>
                  {row.lookupError || issues[index] || 'Ready'}</label>}
              </div>
              {r.warnings.filter(w => /^WARNING:|non-MT quantity unit/i.test(w)).map(w => <div className="batch-warning" key={w}>{w}</div>)}
            </div>;
          })}
        </div>
        <div className="email-batch-foot">
          {error ? <span role="alert">{error}</span> : <span role="status">{rows.length === 1 ? 'One enquiry remains. Send it individually.' : incomplete
            ? 'COMPLETE EVERY ENQUIRY FOR BULK SENDING.' : !message ? 'Message too long. Send individually.' : 'All enquiries complete.'}
            {rows.some(row => row.suggestion) && ' Please double-check suggested IMOs before confirming.'}</span>}
          {rows.length > 1 && <>
            <button className="button secondary" disabled={busy || !!progress} onClick={() => void submit(false)}>SAVE DRAFTS</button>
            <button className="button primary" disabled={!message || busy || !!progress} onClick={() => void submit(true)}>
              <Send size={15} />SEND TO SPC ({rows.length})</button>
          </>}
        </div>
      </>}
      {!rows.length && error && <p role="alert">{error}</p>}
      {discard && !busy && <div className="email-batch-bar"><strong>Discard unsaved changes?</strong>
        <button className="button secondary" onClick={() => setDiscard(false)}>KEEP EDITING</button>
        <button className="button secondary" onClick={onClose}>DISCARD</button></div>}
    </div>
  </Modal>;
}
