import { useCallback, useEffect, useRef, useState } from 'react';
import { PARSER_VERSION } from '../shared/parserService';
import { obviousBreaks, sourceLines, splitParts } from '../shared/enquirySplit';
import { Modal } from './ui';
import { liveEnquiryRequest } from './lib/liveEnquiryRequest';
import type { CommercialEnquiry, DraftBatchCancellation } from '../shared/commercialEnquiries';
import { useFixtureData, useFixtureWrite } from './FixtureDialogs';
import { commercialEnquiryApi } from './lib/commercialEnquiryApi';
import { useMobileInterface } from './mobile';

interface SplitProps {
  raw: string;
  expected?: number;
  request?: string;
  save: () => Promise<CommercialEnquiry | undefined>;
  close: () => void;
  complete: (batch?: string) => void;
}

interface CancelProps {
  owner: string;
  batchId: string;
  close: () => void;
  onCancelled: (write: Omit<DraftBatchCancellation, 'requestId'>) => void;
}

export default function MultipleDialog(props: SplitProps | CancelProps) {
  return 'batchId' in props ? <CancelDrafts {...props} /> : <SplitDraft {...props} />;
}

function CancelDrafts({owner, batchId, close, onCancelled}: CancelProps) {
  const mobile = useMobileInterface();
  const {data: rows = [], error: readError} = useFixtureData(useCallback(async signal => {
    const items = await commercialEnquiryApi.batch(owner, batchId, signal);
    return items.map(({inboxId, record, rawText}) => ({
      text: record?.reviewed.formattedText || rawText,
      target: {inboxId, id: record?.id ?? crypto.randomUUID(), expectedRevision: record?.revision ?? 0},
    }));
  }, [owner, batchId]));
  const {save, busy, error} = useFixtureWrite();
  const [excluded, setExcluded] = useState<string[]>([]);
  const items = rows.filter(row => !excluded.includes(row.target.inboxId)).map(row => row.target);
  function submit() {
    if (!items.length || busy || readError) return;
    const body: Omit<DraftBatchCancellation, 'requestId'> = { action: 'cancel-drafts', dataMode: 'live', batchId, items };
    return save(body, commercialEnquiryApi.writeBatch, () => onCancelled(body));
  }
  return <Modal title="BULK CANCEL" wide={mobile} onClose={busy ? undefined : close}>
    <div className="email-batch sent-batch">
      {!rows.length && !readError && <p role="status">Loading enquiries...</p>}
      <div className="email-batch-rows">
        {rows.map(({text, target: {inboxId}}) => <label className="sent-batch-row" key={inboxId}>
          <input type="checkbox" checked={!excluded.includes(inboxId)} disabled={busy}
            onChange={event => setExcluded(event.target.checked ? excluded.filter(id => id !== inboxId) : [...excluded, inboxId])} />
          <span>{text}</span>
        </label>)}
      </div>
      {(readError || error) && <strong role="alert" className="batch-warning">{readError || error}</strong>}
      <div className="email-batch-foot">
        <button type="button" className="button secondary" disabled={busy} onClick={close}>BACK</button>
        <button type="button" className="button danger" disabled={busy || !items.length} onClick={() => void submit()}>
          CONFIRM CANCEL ({items.length})
        </button>
      </div>
    </div>
  </Modal>;
}

function SplitDraft({ raw, expected, request, save, close, complete }: SplitProps) {
  const [initial] = useState(() => obviousBreaks(raw));
  const [breaks, setBreaks] = useState(initial);
  const [checking, setChecking] = useState(() => !initial.length && sourceLines(raw).length > 1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [aiId] = useState(() => crypto.randomUUID());
  const write = useRef<{ key: string; id: string } | null>(null);
  const [choosing, setChoosing] = useState<number>();
  const parts = splitParts(raw, breaks);
  const mismatch = !!expected && expected !== parts.length;
  const canSplit = !checking && !mismatch && parts.length >= 2;

  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    const run = async () => {
      try {
        const res = await liveEnquiryRequest('/api/parser/fix', { dataMode: 'live', action: 'split',
          rawText: raw, requestId: aiId, sourceRevision: request || aiId, parserVersion: PARSER_VERSION }, controller.signal, 25_000);
        if (!res.ok) throw new Error();
        const result = await res.json();
        const valid = new Set(sourceLines(raw).slice(1).map(line => line.at));
        const offsets: number[] = result.breaks;
        if (result.requestId !== aiId || !Array.isArray(offsets) || offsets.length > 59 ||
            offsets.some((at,i) => !valid.has(at) || at <= (offsets[i-1] ?? 0))) throw new Error();
        if (!controller.signal.aborted) setBreaks(offsets);
      } catch {
        if (!controller.signal.aborted) setError('AI UNAVAILABLE. SPLIT MANUALLY.');
      } finally { if (!controller.signal.aborted) setChecking(false); }
    };
    const start = window.setTimeout(() => void run(), 0);
    return () => { clearTimeout(start); controller.abort(); };
  }, [aiId, checking, raw, request]);

  function adjust(next: number[]) {
    setBreaks(next);
    setError('');
    setChoosing(undefined);
  }
  async function submit(keep: boolean) {
    if (busy || (!keep && !canSplit)) return;
    setBusy(true);
    setChecking(false);
    setError('');
    try {
      const draft = await save();
      if (!draft || (draft.workingText ?? draft.source.rawText) !== raw) throw new Error();
      const input = { action:'split', dataMode:'live', splitRequestId: request ?? null,
        id: draft.id, expectedRevision: draft.revision, parts: keep ? [] : parts };
      const key = JSON.stringify(input);
      if (write.current?.key !== key) write.current = { key, id: crypto.randomUUID() };
      const response = await liveEnquiryRequest('/api/enquiries/records', { ...input, requestId:write.current.id }, undefined, 35_000);
      if (response.status === 409) { setError('ENQUIRY CHANGED. REOPEN TO REVIEW.'); return; }
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (keep ? result.kept !== true : typeof result.batchId !== 'string' || result.size !== parts.length) throw new Error();
      complete(result.batchId);
    } catch { setError('NOT CONFIRMED. RETRY OR RELOAD.'); }
    finally { setBusy(false); }
  }

  return <Modal title="MULTIPLE" onClose={busy ? undefined : close}>
    <div className="email-batch">
      <div className="email-batch-bar">
        <strong role="status">{checking ? 'CHECKING…' : parts.length === 1 && !expected ? '1 ENQUIRY' :
          parts.length + (expected ? ' / ' + expected : '') + ' ENQUIRIES'}</strong>
        {checking && <button className="button secondary" onClick={() => setChecking(false)}>SPLIT MANUALLY</button>}
        {!checking && mismatch && <strong className="batch-warning" role="alert">COUNT MISMATCH</strong>}
      </div>
      <div className="email-batch-rows">
        {parts.map((part,index) => {
          const start = breaks[index-1] ?? 0;
          const firstWord = part.search(/\S/);
          return <div key={breaks[index-1] ?? 0}>
            <div className="email-batch-bar">
              <strong>{index+1}</strong>
              <div className="email-batch-actions">
                {index > 0 && <button className="button secondary" disabled={busy || checking}
                  onClick={() => adjust(breaks.filter((_,i) => i !== index-1))}>JOIN PREVIOUS</button>}
                <button className="button secondary" disabled={busy || checking || parts.length >= 60}
                  aria-pressed={choosing === index} onClick={() => setChoosing(choosing === index ? undefined : index)}>
                  {choosing === index ? 'CANCEL' : 'SPLIT'}</button>
              </div>
            </div>
            <div className="multiple-text" role="group" aria-label={'Enquiry ' + (index+1)}>{choosing !== index ? part :
              <><strong>NEXT ENQUIRY START</strong>{'\n'}{Array.from(part.matchAll(/\S+|\s+/g), ({0:word,index:at}) =>
                !word.trim() || at === firstWord ? word :
                  <button type="button" key={at} disabled={busy} aria-label={'Start at ' + word}
                    onClick={() => adjust([...breaks.slice(0,index), start+at, ...breaks.slice(index)])}>{word}</button>)}</>}
            </div>
          </div>;
        })}
      </div>
      {error && <strong role="alert" className="batch-warning">{error}</strong>}
      <div className="email-batch-foot">
        {request && <button className="button secondary" disabled={busy} onClick={() => void submit(true)}>KEEP SINGLE</button>}
        <button className="button primary" disabled={busy || !canSplit}
          onClick={() => void submit(false)}>CONFIRM SPLIT</button>
      </div>
    </div>
  </Modal>;
}
