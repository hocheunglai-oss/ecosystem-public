import { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Pencil, Save, Send, Sparkles } from 'lucide-react';
import { type CommercialEnquiryMutation, type EmailBatchWrite } from '../shared/commercialEnquiries';
import { combinedSingaporeMessage } from '../shared/singaporeMessage';
import { batchDraft, batchFields, batchProblem, outbound, suggestImo, vesselKey, type BatchDraft } from './lib/emailBatch';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { useDemo } from './store';
import { Modal } from './ui';
import { useSubmission } from './FixtureDialogs';

export default function EmailBatchDialog({ batchId, onClose, onComplete }: {
  batchId: string;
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
  const [preview, setPreview] = useState(false);
  const submission = useSubmission();
  const controller = useRef<AbortController | null>(null);
  const ports = useRef(state.ports);
  useEffect(() => {
    const run = new AbortController();
    controller.current = run;
    void commercialEnquiryApi.batch(actor.id, batchId, run.signal).then(items => {
      if (!run.signal.aborted) setRows(items.map(row => batchDraft(row, ports.current)));
    }).catch(failure => { if (!run.signal.aborted) setError(failure.message); });
    return () => run.abort();
  }, [actor.id, batchId]);

  const issues = rows.map(batchProblem);
  const incomplete = issues.filter(Boolean).length;
  const message = incomplete ? '' : combinedSingaporeMessage(rows.map(outbound));
  const names = [...new Set(rows.filter(row => !row.reviewed.imo.trim() && !row.suggestion)
    .map(row => vesselKey(row.reviewed.vessel)).filter(Boolean))];

  async function lookup() {
    if (progress || busy || !names.length) return;
    setError('');
    const signal = controller.current!.signal;
    let completed = 0;
    const queue = [...names];
    const starts: number[] = [];
    async function worker() {
      while (queue.length && !signal.aborted) {
        // Stay within the parser's ten-requests-per-minute allowance.
        if (starts.length >= 10 && Date.now() - starts[starts.length - 10] < 61000) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          continue;
        }
        const vessel = queue.shift()!;
        starts.push(Date.now());
        let lookupError = 'No verified match';
        const suggestion = await suggestImo(vessel, signal).catch(() => { lookupError = 'Lookup unavailable'; return undefined; });
        if (signal.aborted) return;
        setRows(current => current.map(row => vesselKey(row.reviewed.vessel) !== vessel || row.reviewed.imo.trim()
          ? row : { ...row, suggestion, lookupError: suggestion ? '' : lookupError }));
        setProgress(++completed + ' / ' + names.length);
      }
    }
    setProgress('0 / ' + names.length);
    await Promise.all([worker(), worker()]);
    if (!signal.aborted) setProgress('');
  }
  function editImo(id: string, imo: string) {
    setDirty(true);
    setRows(current => current.map(row => row.id === id ? batchFields(row, { imo }) : row));
  }
  async function submit(send: boolean, editId?: string) {
    if (busy || progress || rows.length < 2 || (send && (!message || !preview))) return;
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
  return <Modal title={preview ? 'SPC WHATSAPP PREVIEW' : 'REVIEW EMAIL BATCH'}
    onClose={() => { if (!busy) dirty ? setDiscard(true) : onClose(); }}>
    <div className="email-batch">
      {!rows.length && !error && <p role="status">Loading enquiries...</p>}
      {rows.length > 0 && <>
        <div className="email-batch-bar">
          <strong>{rows.length - incomplete} / {rows.length} READY</strong>
          {!preview && rows.length > 1 && <button type="button" className="button secondary" onClick={() => void lookup()} disabled={!names.length || !!progress || busy}>
            <Sparkles size={15} />{progress || 'BULK IMO LOOKUP'}</button>}
        </div>
        {preview ? <pre className="email-batch-preview">{message}</pre> :
          <div className="email-batch-rows">
            {rows.map((row, index) => {
              const r = row.reviewed;
              const url = 'https://www.google.com/search?q=' + encodeURIComponent(r.vessel + ' vessel IMO ' + r.imo);
              return <div key={row.id} className="email-batch-line">
                <div>
                  <strong>{r.vessel || 'Unnamed vessel'}</strong>
                  <div>{[r.eta, ...r.products.map(p => p.grade + ' ' + p.quantityText + ' MT')].filter(Boolean).join(' / ')}</div>
                  <details><summary>Source</summary><pre>{row.workingText}</pre></details>
                  {r.warnings.filter(w => /^WARNING:|non-MT quantity unit/i.test(w)).map(w => <div className="batch-warning" key={w}>{w}</div>)}
                </div>
                <div>
                  <div className="email-batch-imo">
                    <input aria-label={'IMO ' + (index + 1) + ' ' + r.vessel} inputMode="numeric" maxLength={7}
                      disabled={busy || rows.length < 2} placeholder="IMO" value={r.imo}
                      onChange={event => editImo(row.id, event.target.value)} />
                    {r.vessel && <a className="icon-button" title="Check IMO" aria-label={'Check IMO for ' + r.vessel}
                      href={row.suggestion?.url || url} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} /></a>}
                  </div>
                  {row.suggestion && <button className="button secondary" type="button" disabled={busy}
                    onClick={() => editImo(row.id, row.suggestion!.value)}><Check size={14} />CONFIRM {row.suggestion.value}</button>}
                </div>
                <div className="email-batch-status">
                  <span className={issues[index] ? 'batch-warning' : ''}>{row.lookupError || issues[index] || 'Ready'}</span>
                  {rows.length >= 2 && <button type="button" className="icon-button" disabled={busy || !!progress}
                    title="Save drafts and edit enquiry" aria-label={'Save drafts and edit ' + r.vessel}
                    onClick={() => void submit(false, row.id)}><Pencil size={16} /></button>}
                </div>
              </div>;
            })}
          </div>}
        <div className="email-batch-foot">
          <span role="status">{rows.length === 1 ? 'One enquiry remains. Send it individually.' : preview
            ? 'One WhatsApp message. Please double-check all IMOs.' : rows.some(row => row.suggestion)
              ? 'Please double-check suggested IMOs before confirming.' : incomplete
                ? 'Complete every enquiry or send individually.' : !message ? 'Message too long. Send individually.' : 'All enquiries complete.'}</span>
          {rows.length > 1 && (preview ? <>
            <button className="button secondary" disabled={busy} onClick={() => setPreview(false)}>BACK</button>
            <button className="button primary" disabled={!message || busy} onClick={() => void submit(true)}>
              <Send size={15} />SEND TO SPC ({rows.length})</button>
          </> : <>
            <button className="button secondary" disabled={busy || !!progress} onClick={() => void submit(false)}><Save size={15} />SAVE DRAFTS</button>
            <button className="button primary" disabled={!message || busy || !!progress} onClick={() => setPreview(true)}>PREVIEW ({rows.length})</button>
          </>)}
        </div>
      </>}
      {error && <p role="alert">{error}</p>}
      {discard && !busy && <div className="email-batch-bar"><strong>Discard unsaved changes?</strong>
        <button className="button secondary" onClick={() => setDiscard(false)}>KEEP EDITING</button>
        <button className="button secondary" onClick={onClose}>DISCARD</button></div>}
    </div>
  </Modal>;
}
