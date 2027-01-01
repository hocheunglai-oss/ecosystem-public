import { useEffect, useRef, useState } from 'react';
import { PARSER_VERSION } from '../shared/parserService';
import { obviousBreaks, sourceLines, splitParts } from '../shared/enquirySplit';
import { Modal } from './ui';
import { liveEnquiryRequest } from './lib/liveEnquiryRequest';
import type { CommercialEnquiry } from '../shared/commercialEnquiries';

interface Props {
  raw: string;
  expected?: number;
  request?: string;
  edited: boolean;
  save: () => Promise<CommercialEnquiry | undefined>;
  close: () => void;
  complete: (batch?: string) => void;
}

export default function MultipleDialog({ raw, expected, request, edited, save, close, complete }: Props) {
  const [initial] = useState(() => obviousBreaks(raw));
  const [breaks, setBreaks] = useState(initial);
  const [checking, setChecking] = useState(() => !initial.length && sourceLines(raw).length > 1);
  const [error, setError] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [aiId] = useState(() => crypto.randomUUID());
  const write = useRef<{ key: string; id: string } | null>(null);
  const [choosing, setChoosing] = useState<number>();
  const parts = splitParts(raw, breaks);
  const mismatch = !!expected && expected !== parts.length;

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
    if (busy || (!keep && (checking || mismatch || parts.length < 2 || edited && !accepted))) return;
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
      {edited && <label className="check-label"><input type="checkbox" checked={accepted} disabled={busy}
        onChange={event => setAccepted(event.target.checked)} />REPLACE EDITED FIELDS WITH NEW DRAFTS</label>}
      {error && <strong role="alert" className="batch-warning">{error}</strong>}
      <div className="email-batch-foot">
        {request && <button className="button secondary" disabled={busy} onClick={() => void submit(true)}>KEEP SINGLE</button>}
        <button className="button primary" disabled={busy || checking || mismatch || parts.length < 2 || edited && !accepted}
          onClick={() => void submit(false)}>CONFIRM SPLIT</button>
      </div>
    </div>
  </Modal>;
}
