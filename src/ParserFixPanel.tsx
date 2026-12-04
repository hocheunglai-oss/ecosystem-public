import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { applicableSuggestions, PARSER_TEXT_LIMIT, PARSER_VERSION, type ParserFields, type ParserSuggestion } from '../shared/parserService';
import { useAccess } from './auth';
import { useTestWorkspace } from './TestWorkspace';
import { parserApi } from './lib/parserApi';
import './parser-service.css';
export default function ParserFixPanel({ rawText, current, sourceRevision, canApply, disabled, onApply, onReceipt, onBusyChange }: { rawText: string; current: ParserFields; sourceRevision: string; canApply(item: ParserSuggestion): boolean; disabled: boolean; onReceipt?(attempt: { id: string; raw: string }): void; onBusyChange?(busy: boolean): void; onApply(items: ParserSuggestion[], warnings: string[], requestId: string): void }) {
  const { user, preview } = useAccess();
  const { dataMode, generation } = useTestWorkspace();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const busyCallback = useRef(onBusyChange); busyCallback.current = onBusyChange;
  function updateBusy(value: boolean) { setBusy(value); busyCallback.current?.(value); }
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const controller = useRef<AbortController | null>(null), epoch = useRef(0);
  const scope = { rawText, sourceRevision, dataMode, generation, userId: user?.id, current, disabled, preview, canApply, onApply };
  const latest = useRef(scope);
  latest.current = scope;
  useEffect(() => () => { epoch.current++; controller.current?.abort(); busyCallback.current?.(false); }, []);
  useEffect(() => { epoch.current++; controller.current?.abort(); updateBusy(false); setError(''); request.current = null; }, [dataMode, generation, user?.id]);
  const canFix = !disabled && !preview && !busy && rawText.trim() && (dataMode !== 'test' || generation);
  async function fix() {
    if (!canFix) return;
    if (new TextEncoder().encode(rawText).byteLength > PARSER_TEXT_LIMIT) { setError('Enquiry exceeds 20 KB.'); return; }
    const input = { rawText, current, sourceRevision, parserVersion: PARSER_VERSION, dataMode, ...(dataMode === 'test' ? { generation } : {}) };
    const fingerprint = JSON.stringify(input);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
    const requestId = request.current.id, run = ++epoch.current;
    function isCurrent() {
      const current = latest.current;
      return run === epoch.current && current.rawText === rawText && current.dataMode === dataMode && current.generation === generation && current.userId === scope.userId;
    }
    controller.current?.abort(); controller.current = new AbortController(); updateBusy(true); setError('');
    try {
      const result = await parserApi.fix({ ...input, requestId }, controller.current.signal);
      if (!isCurrent()) return;
      if (result.sourceRevision !== sourceRevision || result.requestId !== requestId || result.parserVersion !== PARSER_VERSION) throw new Error('AI response does not match this enquiry.');
      onReceipt?.({ id: requestId, raw: rawText });
      const target = latest.current;
      if (target.sourceRevision !== sourceRevision || target.disabled || target.preview) return;
      const items = applicableSuggestions(result, sourceRevision, current, target.current).filter(target.canApply);
      target.onApply(items, result.warnings, requestId);
    } catch (failure) {
      if (!isCurrent()) return;
      const receiptState = (failure as { operationState?: string } | null)?.operationState;
      if (receiptState === 'pending' || receiptState === 'failed') onReceipt?.({ id: requestId, raw: rawText });
      setError(failure instanceof Error ? failure.message : 'AI FIX unavailable.');
      if (receiptState === 'failed') request.current = null;
    } finally { if (run === epoch.current) updateBusy(false); }
  }
  return <div className="parser-ai">
    <button className="button secondary" disabled={!canFix} onClick={() => void fix()}><Sparkles size={15} />{busy ? 'AI FIX…' : 'AI FIX'}</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
