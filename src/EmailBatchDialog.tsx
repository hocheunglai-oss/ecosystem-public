import { useMobileInterface } from './mobile';
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Pencil, Send, Sparkles, SquarePen, X } from 'lucide-react';
import { useSpcDestination } from './SpcDestinationPicker';
import { type CommercialEnquiryMutation, type EmailBatchWrite, type SpcGroups } from '../shared/commercialEnquiries';
import { combineMessageParts, formatReviewedMessage } from '../shared/singaporeMessage';
import { directoryImos, batchDraft, batchFields, batchReview, batchQuantity, suggestImo, vesselKey, type BatchDraft, type BatchSession } from './lib/emailBatch';
import { enquiryRemarkParts } from './lib/parser';
import { EnquiryEtaInput } from './EnquiryEtaInput';
import { vesselAndImo } from './lib/vesselSnippet';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { useDemo } from './store';
import { fixtureGrades as grades } from '../shared/fixtureWorkflow';
import { Field, Modal } from './ui';
import SentBatchDialog from './SentBatchDialog';
import { useImoHandoff } from './useImoHandoff';
import { useFixtureWrite } from './FixtureDialogs';

export default function EmailBatchDialog(props: React.ComponentProps<typeof SentBatchDialog> | React.ComponentProps<typeof DraftBatchDialog>) {
  return 'owner' in props ? <SentBatchDialog {...props} /> : <DraftBatchDialog {...props} />;
}

function DraftBatchDialog({ batchId, session, spcGroups, editedId, onClose, onComplete }: {
  spcGroups?: SpcGroups;
  batchId: string;
  editedId?: string;
  session: BatchSession;
  onClose: () => void;
  onComplete: (write: Omit<EmailBatchWrite, 'requestId'>, editId?: string) => void;
}) {
  const { actor, state } = useDemo();
  const spc = useSpcDestination(spcGroups);
  const [rows, setRows] = useState<BatchDraft[]>([]);
  const [multiple, setMultiple] = useState(false);
  const { save, busy, error, setError } = useFixtureWrite();
  const [progress, setProgress] = useState('');
  const mobile = useMobileInterface();
  const [editing, setEditing] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const ports = useRef(state.ports);
  const editedRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    editedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [editedId, rows.length]);
  useEffect(() => {
    const run = new AbortController();
    controller.current = run;
    void commercialEnquiryApi.batch(actor.id, batchId, run.signal).then(items => {
      if (run.signal.aborted) return;
      const cached = session.results.get(batchId);
      setMultiple(Boolean(items[0]?.multiple));
      setRows(items.map(item => {
        let row = batchDraft(item, ports.current);
        const edit = session.edits.get(item.inboxId);
        if (edit && edit.revision === row.expectedRevision && (!item.record || item.record.id === edit.id)) {
          row = batchFields(row, { vessel: edit.vessel, imo: edit.imo });
        } else session.edits.delete(item.inboxId);
        return row.reviewed.imo.trim() ? row : { ...row, ...cached?.get(vesselKey(row.reviewed.vessel)) };
      }));
    }).catch(failure => { if (!run.signal.aborted) setError(failure.message); });
    return () => run.abort();
  }, [actor.id, batchId, session]);

  const messages = rows.map(({reviewed}) => formatReviewedMessage({
    ...reviewed, specialTerms: enquiryRemarkParts(reviewed.remarks.toUpperCase()),
  }));
  const reviews = rows.map((row, i) => batchReview(row, messages[i]));
  const incomplete = reviews.filter(review => review.problem).length;
  const locked = busy || rows.length < 2;
  const { openImo, pasteImo } = useImoHandoff(id => {
    const row = rows.find(item => item.id === id);
    return !locked && !discard && row ? JSON.stringify([actor.id, batchId, row.expectedRevision, row.reviewed.vessel, row.reviewed.imo]) : undefined;
  }, (id, pasted) => {
    setRows(current => current.map(row => row.id === id ? { ...row, pasted } : row));
    setError(pasted ? '' : 'Check vessel and IMO');
  });
  const message = !incomplete && combineMessageParts(messages);
  const cannotSave = locked || !!progress || rows.some(row => row.pasted);
  const cannotSend = cannotSave || !message || spc.required;
  const names = [...new Set(rows.flatMap(({reviewed, suggestion, pasted}) =>
    reviewed.imo.trim() || suggestion || pasted ? [] : vesselKey(reviewed.vessel)).filter(Boolean))];

  async function lookup(targets: string[]) {
    if (progress || busy || !targets.length) return;
    setError('');
    const signal = controller.current!.signal;
    let completed = 0;
    const { starts, results } = session;
    const cached = results.get(batchId) ?? new Map();
    results.set(batchId, cached);
    setProgress('0 / ' + targets.length);
    function show(vessel: string, suggestion?: BatchDraft['suggestion'], lookupError = 'No verified match') {
      const result = { suggestion, lookupError: suggestion ? '' : lookupError };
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
  function edit(id: string, changes: Partial<BatchDraft['reviewed']>) {
    setDirty(true);
    setRows(current => current.map(row => row.id === id ? batchFields(row, changes) : row));
  }
  function close() {
    if (busy) return;
    if (dirty && !mobile) return setDiscard(true);
    // X is not Save Drafts. Keep only the editable phone fields for this workspace.
    if (dirty) for (const { id, source, expectedRevision, reviewed } of rows) {
      if (source.inboxId) session.edits.set(source.inboxId, {
        id, revision: expectedRevision, vessel: reviewed.vessel, imo: reviewed.imo,
      });
    }
    onClose();
  }
  function paste(event: React.ClipboardEvent<HTMLInputElement>, id: string) {
    const pair = vesselAndImo(event.clipboardData.getData('text/plain'));
    if (pair) { event.preventDefault(); edit(id, pair); return; }
    pasteImo(event, id);
  }
  async function submit(send: boolean, editId?: string) {
    if (send ? cannotSend : cannotSave) return;
    const items: CommercialEnquiryMutation[] = rows.map(({id, requestId, source, workingText, expectedRevision, reviewed}) => ({
      id, requestId, source, workingText, expectedRevision, reviewed, dataMode: 'live', action: send ? 'confirm' : 'save',
      ...(send && spc.confirm),
    }));
    const body = { batchId, dataMode: 'live' as const, action: send ? 'confirm-batch' as const : 'save-batch' as const, items };
    const signal = controller.current!.signal;
    return save(body, write => commercialEnquiryApi.writeBatch(write, signal), () => {
      if (!signal.aborted) onComplete(body, editId);
    });
  }
  const ready = `${rows.length - incomplete} / ${rows.length} READY`;
  const lookupButton = rows.length > 1 && <button type="button" className="button secondary"
    onClick={() => void lookup(names)} disabled={!names.length || !!progress || busy}>
    {!mobile && <Sparkles size={15} />}{progress || 'BULK IMO LOOKUP'}</button>;
  return <Modal title={mobile ? 'BULK REVIEW' : multiple ? 'REVIEW MULTIPLE ENQUIRIES' : 'REVIEW EMAIL BATCH'}
    wide={mobile} headerActions={mobile && lookupButton} onClose={close}>
    <div className="email-batch">
      {!rows.length && !error && <p role="status">Loading enquiries...</p>}
      {rows.length > 0 && <>
        {!mobile && <div className="email-batch-bar"><strong>{ready}</strong>{lookupButton}</div>}
        {rows.some(row => row.suggestion || row.pasted) &&
          <strong className="batch-check" role="status">Please double-check suggested IMOs before confirming.</strong>}
        <div className="email-batch-rows">
          {rows.map((row, index) => {
            const r = row.reviewed;
            const { problem, warnings } = reviews[index];
            const details = (messages[index] || r.formattedText).split(' / ').slice(1).join(' / ');
            const sourceLink = !row.suggestion?.edition && row.suggestion?.url;
            const url = sourceLink || 'https://www.google.com/search?q=' + encodeURIComponent(r.vessel + ' vessel IMO ' + (row.suggestion?.value || r.imo));
            const noMatch = row.lookupError === 'No verified match';
            return <div key={row.id} className="email-batch-line" ref={row.id === editedId ? editedRow : undefined}>
              <div className="email-batch-summary">
                <input id={row.id} aria-label={'Vessel ' + (index + 1)}
                  aria-invalid={noMatch}
                  value={r.vessel} maxLength={500} placeholder="VESSEL" disabled={locked}
                  onPaste={event => paste(event, row.id)}
                  onChange={event => edit(row.id, { vessel: event.target.value })} />
                <span>{details}</span>
                {rows.length >= 2 && <div className="email-batch-actions">
                  {(!mobile || editing === row.id) && <button type="button" className="icon-button" disabled={locked}
                    aria-label={'Edit date and quantities for ' + r.vessel} aria-expanded={editing === row.id}
                    onClick={() => setEditing(editing === row.id ? undefined : row.id)}><Pencil size={16} /></button>}
                  <button type="button" className="icon-button" disabled={cannotSave}
                    aria-label={'Save drafts and edit ' + r.vessel} title="EDIT FULL ENQUIRY"
                    onClick={() => void submit(false, row.id)}><SquarePen size={16} /></button>
                </div>}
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
                : !noMatch && problem === 'Check IMO' && !r.imo.trim()
                  ? <button type="button" className="button secondary" disabled={busy || !!progress}
                    aria-label={'Look up IMO for ' + r.vessel}
                    onClick={() => void lookup([vesselKey(r.vessel)])}>{row.lookupError ? 'RETRY' : 'LOOK UP IMO'}</button>
                : <label htmlFor={noMatch ? row.id : undefined} className={problem ? 'batch-warning' : ''}>
                  {row.lookupError || problem || 'Ready'}</label>}
              </div>
              {editing === row.id && <div className="batch-row-fields">
                <Field label="ETA">
                  <EnquiryEtaInput value={r.eta} disabled={locked} referenceDay={row.referenceDay}
                    onChange={eta => edit(row.id, { eta })} />
                </Field>
                {grades.map(grade => <Field key={grade} label={grade + ' MT'}>
                  <input value={r.products.find(p => p.grade === grade)?.quantityText ?? ''} maxLength={100} disabled={locked}
                    onBlur={event => {
                      if (!event.target.value.trim() && grade !== 'LSMGO')
                        edit(row.id, grade === 'HSFO' ? {rmk: false} : {viscosity: []});
                    }}
                    onChange={event => edit(row.id, batchQuantity(r, grade, event.target.value))} />
                </Field>)}
              </div>}
              {!row.pasted && row.suggestion?.edition && <a className="batch-citation" href={row.suggestion.url}
                target="_blank" rel="noopener noreferrer">European Commission · EMSA · EU MRV {row.suggestion.edition}</a>}
              {warnings.map(w => <div className="batch-warning" key={w}>{w}</div>)}
            </div>;
          })}
        </div>
        {rows.length > 1 && spc.picker(busy)}
        <div className="email-batch-foot">
          {error ? <span role="alert">{error}</span> : (!mobile || rows.length === 1 || (!incomplete && !message)) &&
            <span role="status">{rows.length === 1 ? 'One enquiry remains. Send it individually.' : incomplete
            ? 'COMPLETE EVERY ENQUIRY FOR BULK SENDING.' : !message ? 'Message too long. Send individually.' : 'All enquiries complete.'}
            </span>}
          {rows.length > 1 && <>
            <button className="button secondary" disabled={cannotSave} onClick={() => void submit(false)}>SAVE DRAFTS</button>
            <button className="button primary" disabled={cannotSend} onClick={() => void submit(true)}>
              <Send size={15} />SEND TO {spc.label} ({rows.length})</button>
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
