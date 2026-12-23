import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Pencil, Send, Sparkles, X } from 'lucide-react';
import { useSpcDestination } from './SpcDestinationPicker';
import { type CommercialEnquiryMutation, type EmailBatchWrite, type SpcGroups } from '../shared/commercialEnquiries';
import { combinedSingaporeMessage, formatSingaporeMessage } from '../shared/singaporeMessage';
import { directoryImos, batchDraft, batchFields, batchProblem, outbound, suggestImo, vesselKey, type BatchDraft, type BatchLookups } from './lib/emailBatch';
import { vesselAndImo } from './lib/vesselSnippet';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { useDemo } from './store';
import { Modal } from './ui';
import SentBatchDialog from './SentBatchDialog';
import { useImoHandoff } from './useImoHandoff';
import { useSubmission } from './FixtureDialogs';

export default function EmailBatchDialog(props: React.ComponentProps<typeof SentBatchDialog> | React.ComponentProps<typeof DraftBatchDialog>) {
  return 'owner' in props ? <SentBatchDialog {...props} /> : <DraftBatchDialog {...props} />;
}

function DraftBatchDialog({ batchId, lookups, spcGroups, onClose, onComplete }: {
  spcGroups?: SpcGroups;
  batchId: string;
  lookups: BatchLookups;
  onClose: () => void;
  onComplete: (write: EmailBatchWrite, editId?: string) => void;
}) {
  const { actor, state } = useDemo();
  const spc = useSpcDestination(spcGroups);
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
  const { openImo, pasteImo } = useImoHandoff(id => {
    const row = rows.find(item => item.id === id);
    return !locked && !discard && row ? JSON.stringify([actor.id, batchId, row.expectedRevision, row.reviewed.vessel, row.reviewed.imo]) : undefined;
  }, (id, pasted) => {
    setRows(current => current.map(row => row.id === id ? { ...row, pasted } : row));
    setError(pasted ? '' : 'Check vessel and IMO');
  });
  const awaitingConfirmation = rows.some(row => row.pasted);
  const message = incomplete ? '' : combinedSingaporeMessage(rows.map(outbound));
  const names = [...new Set(rows.filter(row => !row.reviewed.imo.trim() && !row.suggestion && !row.pasted)
    .map(row => vesselKey(row.reviewed.vessel)).filter(Boolean))];

  async function lookup(targets: string[]) {
    if (progress || busy || !targets.length) return;
    setError('');
    const signal = controller.current!.signal;
    let completed = 0;
    const { starts, results } = lookups;
    const cached = results.get(batchId) ?? new Map();
    results.set(batchId, cached);
    setProgress('0 / ' + targets.length);
    function show(vessel: string, suggestion?: BatchDraft['suggestion'], lookupError = 'No verified match') {
      const result = suggestion ? { suggestion, lookupError: '' } : { lookupError };
      if (lookupError !== 'Lookup unavailable') cached.set(vessel, result);
      else cached.delete(vessel);
      setRows(current => current.map(row => vesselKey(row.reviewed.vessel) !== vessel || row.reviewed.imo.trim() || row.pasted
        ? row : { ...row, ...result }));
      setProgress(++completed + ' / ' + targets.length);
    }
    const hits = await directoryImos(targets, signal).catch(() => new Map<string, NonNullable<BatchDraft['suggestion']>>());
    if (signal.aborted) return;
    for (const [vessel, hit] of hits) show(vessel, hit);
    const queue = targets.filter(name => !hits.has(name));
    let limited = false;
    async function worker() {
      while (queue.length && !signal.aborted && !limited) {
        // Stay within the parser's ten-requests-per-minute allowance.
        while (starts.length && Date.now() - starts[0] >= 61000) starts.shift();
        if (starts.length >= 10) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          continue;
        }
        const vessel = queue.shift()!;
        starts.push(Date.now());
        try {
          const suggestion = await suggestImo(vessel, signal);
          if (!signal.aborted) show(vessel, suggestion);
        } catch (error) {
          if (signal.aborted) return;
          if ((error as { status?: number })?.status === 429) limited = true;
          show(vessel, undefined, 'Lookup unavailable');
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(queue.length, 4) }, worker));
    if (!signal.aborted && limited) for (const vessel of queue) show(vessel, undefined, 'Lookup unavailable');
    if (!signal.aborted) setProgress('');
  }
  function edit(id: string, changes: { imo: string } | { vessel: string }) {
    setDirty(true);
    setRows(current => current.map(row => row.id === id ? batchFields(row, changes) : row));
  }
  function paste(event: React.ClipboardEvent<HTMLInputElement>, id: string) {
    const pair = vesselAndImo(event.clipboardData.getData('text/plain'));
    if (pair) { event.preventDefault(); edit(id, pair); return; }
    pasteImo(event, id);
  }
  async function submit(send: boolean, editId?: string) {
    if (locked || progress || awaitingConfirmation || (send && (!message || spc.required))) return;
    const items: CommercialEnquiryMutation[] = rows.map(({id, requestId, source, workingText, expectedRevision, reviewed}) => ({
      dataMode: 'live', id, requestId, source, workingText, expectedRevision, reviewed, action: send ? 'confirm' : 'save',
      ...(send && spc.destination ? { spcDestination: spc.destination } : {}),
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
        {rows.some(row => row.suggestion || row.pasted) &&
          <strong className="batch-check" role="status">Please double-check suggested IMOs before confirming.</strong>}
        <div className="email-batch-rows">
          {rows.map((row, index) => {
            const r = row.reviewed;
            const details = (formatSingaporeMessage(outbound(row)) || r.formattedText).split(' / ').slice(1).join(' / ');
            const sourceLink = !row.suggestion?.edition && row.suggestion?.url;
            const url = sourceLink || 'https://www.google.com/search?q=' + encodeURIComponent(r.vessel + ' vessel IMO ' + (row.suggestion?.value || r.imo));
            const noMatch = row.lookupError === 'No verified match';
            return <div key={row.id} className="email-batch-line">
              <div className="email-batch-summary">
                <input id={row.id} aria-label={'Vessel ' + (index + 1)}
                  aria-invalid={noMatch}
                  value={r.vessel} maxLength={500} placeholder="VESSEL" disabled={locked}
                  onPaste={event => paste(event, row.id)}
                  onChange={event => edit(row.id, { vessel: event.target.value })} />
                <span>{details}</span>
                {rows.length >= 2 && <button type="button" className="icon-button" disabled={busy || !!progress || awaitingConfirmation}
                  aria-label={'Save drafts and edit ' + r.vessel}
                  onClick={() => void submit(false, row.id)}><Pencil size={16} /></button>}
              </div>
              <div className="email-batch-imo">
                <input aria-label={'IMO ' + (index + 1) + ' ' + r.vessel} inputMode="numeric" maxLength={7}
                  onPaste={event => paste(event, row.id)}
                  disabled={locked} placeholder="IMO" value={r.imo}
                  onChange={event => edit(row.id, { imo: event.target.value })} />
                {r.vessel && <a className="icon-button" title="Check IMO" aria-label={'Check IMO for ' + r.vessel}
                  onClick={event => openImo(event, row.id, !!sourceLink)} href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} /></a>}
              </div>
              <div className="email-batch-status">
                {row.pasted ? <>
                  <span>{r.vessel} ({r.imo || '—'}) →</span>
                  <button className="button secondary" type="button" disabled={busy}
                    onClick={() => edit(row.id, row.pasted!)}>Confirm {row.pasted.vessel} ({row.pasted.imo})</button>
                  <button className="icon-button" type="button" aria-label="Dismiss suggestion" disabled={busy}
                    onClick={() => setRows(current => current.map(item => item.id === row.id ? { ...item, pasted: undefined } : item))}>
                    <X size={16} /></button>
                </> : row.suggestion ? <button className="button secondary" type="button" disabled={busy}
                  onClick={() => edit(row.id, { imo: row.suggestion!.value })}>CONFIRM {row.suggestion.value}</button>
                : !noMatch && issues[index] === 'Check IMO' && !r.imo.trim()
                  ? <button type="button" className="button secondary" disabled={busy || !!progress}
                    aria-label={'Look up IMO for ' + r.vessel}
                    onClick={() => void lookup([vesselKey(r.vessel)])}>{row.lookupError ? 'RETRY' : 'LOOK UP IMO'}</button>
                : <label htmlFor={noMatch ? row.id : undefined} className={issues[index] ? 'batch-warning' : ''}>
                  {row.lookupError || issues[index] || 'Ready'}</label>}
              </div>
              {!row.pasted && row.suggestion?.edition && <a className="batch-citation" href={row.suggestion.url}
                target="_blank" rel="noopener noreferrer">European Commission · EMSA · EU MRV {row.suggestion.edition}</a>}
              {r.warnings.filter(w => /^WARNING:|non-MT quantity unit/i.test(w)).map(w => <div className="batch-warning" key={w}>{w}</div>)}
            </div>;
          })}
        </div>
        {rows.length > 1 && spc.picker(busy)}
        <div className="email-batch-foot">
          {error ? <span role="alert">{error}</span> : <span role="status">{rows.length === 1 ? 'One enquiry remains. Send it individually.' : incomplete
            ? 'COMPLETE EVERY ENQUIRY FOR BULK SENDING.' : !message ? 'Message too long. Send individually.' : 'All enquiries complete.'}
            </span>}
          {rows.length > 1 && <>
            <button className="button secondary" disabled={busy || !!progress || awaitingConfirmation} onClick={() => void submit(false)}>SAVE DRAFTS</button>
            <button className="button primary" disabled={!message || spc.required || busy || !!progress || awaitingConfirmation} onClick={() => void submit(true)}>
              <Send size={15} />SEND TO {spc.destination?.toUpperCase() ?? 'SPC'} ({rows.length})</button>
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
