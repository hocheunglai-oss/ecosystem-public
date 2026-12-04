import { useEffect, useRef, useState } from 'react';
import { isAiParserField, parserFieldKeys, parserFieldLabels, type ParserReport, type ParserReportDetail, type ParserReportPage, type ParserReportSummary, type ParserSnapshot, type ParserReviewAnalysis, type ParserReviewInput } from '../shared/parserService';
import { useAccess } from './auth';
import { useTestWorkspace } from './TestWorkspace';
import { parserApi } from './lib/parserApi';
import { enquiryViscosities, formatEnquiry, retainEnquiryEtaYears, reviewEnquiryEta } from './lib/parser';
import { rawParserSnapshot } from '../shared/parserReplay';
import { canReadParserReports } from './lib/testWorkspace';
import { Modal } from './ui';
import './parser-service.css';

type Queue = ParserReportSummary['workflow']['stage'];
const pendingQueues = ['pending_user', 'pending_ai'] as const;
const queueLabels: Record<Queue, string> = { pending_user: 'PENDING YOUR REVIEW', pending_ai: 'PENDING AI REVIEW', reviewed: 'REVIEWED' };
const time = (value: string) => `${new Date(value).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong' })} HKT`;
function formatSnapshot({ fields, rmk, viscosity }: Pick<ParserSnapshot, 'fields' | 'rmk' | 'viscosity'>) {
  return formatEnquiry({ ...fields, buyerName: fields.buyerText, portName: fields.portText, rmk, vlsfoMaxRemarks: viscosity });
}

function correctionBaseline(item: ParserReportDetail): ParserSnapshot {
  const snapshot = item.workflow.expected ?? item.capture?.submitted ??
    { fields: item.corrected, standardText: '', warnings: [], rmk: false, viscosity: [] };
  return snapshot.standardText ? snapshot : { ...snapshot, standardText: formatSnapshot(snapshot) };
}

/** Use the AI request's matching capture when available. */
function originalAiVersion({ capture, originalAi: ai, sourceRevision }: ParserReportDetail) {
  if (!ai?.result) return '';
  const suggestions = ai.result.suggestions.filter(item => isAiParserField(item.field));
  const original = capture?.original, submitted = capture?.submitted;
  const specsAgree = original && submitted && original.rmk === submitted.rmk &&
    original.viscosity.join('/') === submitted.viscosity.join('/');
  if (!submitted || (!specsAgree && ai.input.sourceRevision !== sourceRevision)) {
    return suggestions.map(({ field, value }) =>
      parserFieldLabels[field] + ': ' + (ai.input.current[field] || '—') + ' → ' + value).join('\n');
  }
  const fields = { ...ai.input.current };
  for (const { field, value } of suggestions) fields[field] = value;
  return formatSnapshot({ fields, rmk: submitted.rmk, viscosity: submitted.viscosity });
}

function editCorrectVersion(snapshot: ParserSnapshot, standardText: string, etaReference: string): ParserSnapshot {
  const parsed = rawParserSnapshot(standardText);
  const { fields } = parsed;
  fields.buyerText ||= snapshot.fields.buyerText;
  fields.eta = reviewEnquiryEta(retainEnquiryEtaYears(fields.eta, etaReference)).eta;
  const sections = standardText.trim().split(/\s+\/\s+/);
  fields.remarks = sections.length >= 3
    ? sections.slice(parsed.standardText.split(' / ').length).join(' / ').replace(/\*([^*]+)\*/g, '$1')
    : snapshot.fields.remarks;
  return { ...snapshot, fields, standardText, rmk: parsed.rmk, viscosity: parsed.viscosity };
}
function fallbackDetail(item: ParserReport): ParserReportDetail {
  return { ...item, sourceHash: '', buildFingerprint: null, workflow: { revision: 0, stage: 'pending_user', expected: null, notes: '', aiReview: null, replay: null }, originalAi: null, history: [] };
}
function updateStructuredSnapshot(value: ParserSnapshot, patch: Partial<Pick<ParserSnapshot, 'fields' | 'rmk' | 'viscosity'>>): ParserSnapshot {
  const next = { ...value, ...patch };
  return { ...next, standardText: formatSnapshot(next) };
}
function Analysis({ value }: { value: ParserReviewAnalysis }) {
  return <section aria-label="AI review result">
    <h4>AI REVIEW RESULT</h4>
    <p>{value.diagnosis}</p>
    <p>{value.proposedFix}</p>
    {value.regressionExamples.length > 0 && <details>
      <summary>REGRESSION EXAMPLES</summary>
    {value.regressionExamples.map((example, index) => <div key={index}><pre className="parser-source">{example.rawText}</pre><p>{example.reason}</p></div>)}
    </details>}
    {value.warnings.length > 0 && <ul>{value.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
  </section>;
}

export default function ParserReports() {
  const { user, realUser, preview } = useAccess(), { dataMode, generation } = useTestWorkspace();
  const allowed = canReadParserReports(realUser, preview, dataMode, generation);
  const scopeKey = `${user?.id ?? ''}:${dataMode}:${generation ?? ''}:${Boolean(preview)}`;
  const scope = { dataMode, ...(dataMode === 'test' ? { generation } : {}) };
  const [data, setData] = useState<Partial<Record<Queue, ParserReportPage>>>({});
  const [selected, setSelected] = useState<ParserReportDetail | null>(null);
  const [showReviewed, setShowReviewed] = useState(false);
  const [visibleScope, setVisibleScope] = useState(scopeKey);
  const [expected, setExpected] = useState<ParserSnapshot | null>(null), [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState(''), [conflict, setConflict] = useState(false);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const epoch = useRef(0), controller = useRef<AbortController | null>(null), operation = useRef<{ key: string; id: string } | null>(null);
  const lastValidEta = useRef('');
  const baseline = selected && correctionBaseline(selected);
  const dirty = selected?.workflow.stage === 'pending_user' && (JSON.stringify(expected) !== JSON.stringify(baseline) || notes !== selected.workflow.notes);
  function begin(label: string) {
    const current = ++epoch.current; controller.current?.abort(); controller.current = new AbortController(); setBusy(label); setError(''); setNotice(''); setConflict(false);
    return { current, signal: controller.current.signal };
  }
  function accept(item: ParserReportDetail) {
    const snapshot = correctionBaseline(item);
    lastValidEta.current = reviewEnquiryEta(snapshot.fields.eta).eta;
    setSelected(item); setExpected(snapshot); setNotes(item.workflow.notes); setDiscard(null); operation.current = null;
  }
  function navigate(action: () => void) { if (busy) return; if (dirty) setDiscard(() => action); else action(); }
  async function load(queues: readonly Queue[], cursor?: string) {
    if (!allowed) return;
    const { current, signal } = begin('LOADING PARSER REPORTS…');
    const results = await Promise.allSettled(queues.map(queue => parserApi.reports(scope, cursor, signal, queue)));
    if (current !== epoch.current) return;
    setData(previous => {
      const next = { ...previous };
      results.forEach((result, index) => {
        if (result.status !== 'fulfilled') return;
        const queue = queues[index];
        const items = cursor ? previous[queue]?.items ?? [] : [];
        next[queue] = { ...result.value, items: [...items, ...result.value.items.filter(item => !items.some(previousItem => previousItem.id === item.id))] };
      });
      return next;
    });
    if (results.some(result => result.status === 'rejected')) setError('PARSER REPORTS COULD NOT BE LOADED. REFRESH TO TRY AGAIN.');
    setBusy('');
  }
  async function open(item: ParserReport | ParserReportSummary, force = false) {
    if (!allowed) return;
    const { current, signal } = begin('LOADING PARSER REPORT…');
    try {
      // Older deployments/mocks return capture-only rows. Do not invent missing history or AI output.
      const result = force || 'workflow' in item ? await parserApi.reportDetail(item.id, scope, signal) : fallbackDetail(item);
      if (current === epoch.current) accept(result);
    } catch (failure) { if (current === epoch.current) setError(failure instanceof Error ? failure.message : 'PARSER REPORT UNAVAILABLE.'); }
    finally { if (current === epoch.current) setBusy(''); }
  }
  async function act(action: 'approve' | 'review-ai' | 'complete' | 'replay' | 'reopen') {
    if (!allowed || !selected || busy || !expected || action === 'approve' && !expected.standardText.trim()) return;
    const base = { reportId: selected.id, expectedRevision: selected.workflow.revision, ...scope };
    const payload = action === 'approve' ? { ...base, action, expected: { ...expected, warnings: expected.warnings.map(value => value.trim()).filter(Boolean) }, notes } : action === 'complete' ? { ...base, action, aiRequestId: selected.workflow.aiReview?.requestId ?? '' } : { ...base, action };
    const key = JSON.stringify(payload); if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() };
    const requestId = operation.current.id, { current, signal } = begin(action === 'review-ai' ? 'AI REVIEW IN PROGRESS…' : action === 'replay' ? 'REPLAYING CURRENT PARSER…' : 'SAVING REVIEW…');
    try {
      if (action === 'review-ai') {
        const result = await parserApi.reviewAi({ ...base, requestId }, signal);
        if (current === epoch.current) {
          accept({ ...selected, workflow: { ...selected.workflow, aiReview: result } }); setNotice('AI REVIEW SAVED.');
          try { const refreshed = await parserApi.reportDetail(selected.id, scope, signal); if (current === epoch.current) accept(refreshed); } catch { /* The successful receipt remains available; history can be refreshed later. */ }
        }
      } else {
        const result = await parserApi.review({ ...payload, requestId } as ParserReviewInput, signal);
        if (current === epoch.current) {
          accept(result);
          setData(value => {
            const next = { ...value };
            for (const queue of Object.keys(next) as Queue[]) {
              const page = next[queue]!;
              const items = page.items.filter(item => item.id !== result.id);
              if (result.workflow.stage === queue) items.push(result);
              next[queue] = { ...page, items: items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)) };
            }
            return next;
          });
          setNotice(action === 'approve' ? 'SENT TO AI REVIEW.' : action === 'complete' ? 'REVIEW COMPLETE.' : action === 'reopen' ? 'REVIEW REOPENED.' : 'PARSER REPLAY SAVED.');
        }
      }
    } catch (failure) {
      if (current === epoch.current) { if ((failure as { operationState?: string }).operationState === 'failed') operation.current = null; setError(failure instanceof Error ? failure.message : 'REVIEW COULD NOT BE SAVED.'); setConflict((failure as { status?: number }).status === 409); }
    } finally { if (current === epoch.current) setBusy(''); }
  }
  function exportCase() {
    if (!selected || selected.workflow.stage !== 'reviewed' || !selected.workflow.expected) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify({ schemaVersion: 1, kind: 'eco-parser-reviewed-case', exportedAt: new Date().toISOString(), dataMode, report: selected }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `eco-parser-case-${selected.id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  useEffect(() => {
    setVisibleScope(scopeKey); setData({}); setSelected(null); setExpected(null); setNotes(''); setDiscard(null); setError(''); setNotice(''); setShowReviewed(false); operation.current = null; void load(pendingQueues);
    return () => { epoch.current++; controller.current?.abort(); };
  }, [allowed, scopeKey]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);
  if (!allowed || visibleScope !== scopeKey) return null;
  const original = selected?.capture?.original;
  const aiVersion = selected && originalAiVersion(selected);
  const stage = selected?.workflow.stage;
  const isReviewing = stage === 'pending_user';
  const canEdit = isReviewing && !busy;
  const title = stage === 'pending_ai' ? 'COMPLETE AI PARSER REVIEW' : isReviewing ? 'REVIEW PARSER REPORT' : 'PARSER REPORT';
  const invalidWarnings = Boolean(expected && (expected.warnings.length > 100 || expected.warnings.some(value => value.length > 2000)));
  const closeReport = () => navigate(() => { setSelected(null); setExpected(null); setError(''); setNotice(''); });
  function queuePanel(queue: Queue) {
    const page = data[queue];
    return <section key={queue} className="admin-panel parser-report-queue" aria-label={queueLabels[queue]}>
      <header>
        <h3>{queueLabels[queue]}</h3>
        {page && <span className="admin-meta">{page.items.length}{page.nextCursor ? '+' : ''}</span>}
      </header>
      {page?.items.length ? <div className="admin-records">{page.items.map(item => (
        <button className="admin-record" key={item.id} onClick={() => void open(item)} disabled={Boolean(busy)}>
          <strong>{item.corrected.vessel || item.parsed.vessel || 'ENQUIRY'}</strong>
          <span className="admin-meta">{time(item.createdAt)}</span>
        </button>
      ))}</div> : page && <p>NO PARSER REPORTS.</p>}
      {page?.nextCursor && <button className="ui-button" disabled={Boolean(busy)} onClick={() => void load([queue], page.nextCursor!)}>SHOW MORE</button>}
    </section>;
  }
  const messages = <>
    {discard && <div className="admin-notice" role="alert"><strong>UNSAVED CHANGES</strong><div className="admin-actions"><button className="ui-button" onClick={() => setDiscard(null)}>KEEP EDITING</button><button className="ui-button ui-button--danger" onClick={() => { const action = discard; setDiscard(null); action(); }}>DISCARD CHANGES</button></div></div>}
    {error && <div className="admin-error" role="alert">{error}{conflict && selected && <div className="admin-actions"><button className="ui-button" onClick={() => navigate(() => void open(selected, true))}>RELOAD LATEST</button></div>}</div>}
    {busy && <p role="status">{busy}</p>}{notice && <p role="status">{notice}</p>}
  </>;
  return <section className="parser-reports" aria-label="Parser reports">
    <div className="admin-heading"><h2>PARSER REPORTS</h2><button className="ui-button" onClick={() => void load(showReviewed ? [...pendingQueues, 'reviewed'] : pendingQueues)} disabled={Boolean(busy)}>REFRESH</button></div>
    {!selected && messages}
    <div className="parser-report-queues">{pendingQueues.map(queuePanel)}</div>
    <button className="ui-button" aria-expanded={showReviewed} disabled={Boolean(busy)} onClick={() => {
      if (!showReviewed && !data.reviewed) void load(['reviewed']);
      setShowReviewed(!showReviewed);
    }}>REVIEWED REPORTS</button>
    {showReviewed && queuePanel('reviewed')}
    {selected && expected && <Modal title={title} onClose={closeReport} wide>
      <aside className="parser-report-detail" aria-label="Parser report details">
        {messages}
        <div className="parser-report-comparison">
          <label className="field parser-report-raw">RAW ENQUIRY<textarea rows={8} value={selected.rawText} readOnly /></label>
          <div className="parser-report-correction">
            <label className="field">PARSER OUTPUT<textarea rows={2} readOnly value={original?.standardText || formatSnapshot({ fields: selected.parsed, rmk: false, viscosity: [] })} /></label>
            {aiVersion ? <label className="field">AI FIX<textarea rows={2} value={aiVersion} readOnly /></label> :
              selected.originalAi && <p className="admin-meta" aria-label="Original AI result">{selected.originalAi.errorCode?.replaceAll('_', ' ') ??
                (selected.originalAi.state === 'pending' ? 'AI FIX PENDING' : 'NO APPLICABLE AI FIX')}</p>}
            <label className="field">CORRECT VERSION<textarea rows={3} value={expected.standardText} maxLength={20000} readOnly={!canEdit}
              onFocus={() => { lastValidEta.current = reviewEnquiryEta(expected.fields.eta).eta || lastValidEta.current; }}
              onChange={event => {
                const correction = editCorrectVersion(expected, event.target.value, lastValidEta.current);
                if (correction.fields.eta) lastValidEta.current = correction.fields.eta;
                setExpected(correction);
              }} /></label>
            <label className="field">NOTE<input value={notes} maxLength={2000} readOnly={!canEdit} onChange={event => setNotes(event.target.value)} /></label>
          </div>
        </div>
        <details className="parser-report-evidence">
          <summary>REPORT DETAILS</summary>
          <p className="admin-meta">{selected.parserVersion} · {time(selected.createdAt)} · {queueLabels[selected.workflow.stage]}</p>
          <p>{original ? selected.capture?.parseOrigin === 'reparsed' ? 'CAPTURED REPARSE' : 'ORIGINAL PARSE' : 'LEGACY REPORT'}</p>
          {selected.capture?.submitted.standardText && <label className="field">SUBMITTED CORRECTION<textarea rows={2} readOnly value={selected.capture.submitted.standardText} /></label>}
          {selected.notes && <p>{selected.notes}</p>}
          {selected.originalAi?.result?.suggestions.length ? <dl>{selected.originalAi.result.suggestions.map(suggestion => <div key={suggestion.field}>
            <dt>{parserFieldLabels[suggestion.field]}</dt><dd>{suggestion.value} · {suggestion.evidence}</dd>
          </div>)}</dl> : null}
          <div className="parser-review-fields">{parserFieldKeys.map(key => <label key={key} className="field">{parserFieldLabels[key]}
            <input aria-label={`Reviewed ${parserFieldLabels[key]}`} value={expected.fields[key]} maxLength={key === 'remarks' ? 3000 : 500} readOnly={!canEdit}
              onChange={event => setExpected(updateStructuredSnapshot(expected, { fields: { ...expected.fields, [key]: event.target.value } }))} />
          </label>)}</div>
          <div className="users-access-permissions">
            <label className="access-checkbox"><input type="checkbox" checked={expected.rmk} disabled={!canEdit} onChange={event => setExpected(updateStructuredSnapshot(expected, { rmk: event.target.checked }))} />RMK</label>
            {enquiryViscosities.map(value => <label className="access-checkbox" key={value}>
              <input type="checkbox" checked={expected.viscosity.includes(value)} disabled={!canEdit}
                onChange={event => setExpected(updateStructuredSnapshot(expected, { viscosity: event.target.checked ? [value] : [] }))} />{value.toUpperCase()}
            </label>)}
          </div>
          <label className="field">REVIEWED CAUTIONS<textarea rows={3} readOnly={!canEdit} value={expected.warnings.join('\n')} maxLength={200100}
            onChange={event => setExpected({ ...expected, warnings: event.target.value.split('\n') })} /></label>
          {selected.history.length > 0 && <details>
            <summary>REVIEW HISTORY ({selected.history.length})</summary>
            {selected.history.map(item => <p key={item.id}>{item.action.replaceAll('_', ' ').toUpperCase()} · {time(item.createdAt)} · {item.revision}</p>)}
          </details>}
        </details>
        {invalidWarnings && <p className="admin-error" role="alert">USE UP TO 100 CAUTIONS, WITH 2000 CHARACTERS PER LINE.</p>}
        {selected.workflow.aiReview && <Analysis value={selected.workflow.aiReview} />}
        {selected.workflow.replay && <section aria-label="Current parser replay"><h4>CURRENT PARSER REPLAY</h4>
          <p className="admin-status">{selected.workflow.replay.status === 'matched' ? 'MATCHES REVIEWED CORRECTION' : selected.workflow.replay.status === 'different' ? 'DIFFERS FROM REVIEWED CORRECTION' : 'LEGACY SNAPSHOT UNVERIFIED'}</p>
          {selected.workflow.replay.differences.length > 0 && <p>{selected.workflow.replay.differences.map(key => key in parserFieldLabels ? parserFieldLabels[key as keyof typeof parserFieldLabels] : key === 'standardText' ? 'STANDARD FORMAT' : key.toUpperCase()).join(' · ')}</p>}
        </section>}
        <div className="admin-actions">
          <button className="ui-button" disabled={Boolean(busy)} onClick={closeReport}>{stage === 'reviewed' ? 'CLOSE' : 'CANCEL'}</button>
          {isReviewing && <button className="ui-button ui-button--primary" disabled={!canEdit || !expected.standardText.trim() || invalidWarnings || expected.viscosity.length > 1}
            onClick={() => void act('approve')}>PASS TO AI REVIEW</button>}
          {stage === 'pending_ai' && <>
            <button className="ui-button" disabled={Boolean(busy)} onClick={() => void act('review-ai')}>AI FIX</button>
            <button className="ui-button ui-button--primary" disabled={Boolean(busy) || !selected.workflow.aiReview}
              onClick={() => void act('complete')}>COMPLETE AI REVIEW</button>
          </>}
          {stage !== 'pending_user' && <button className="ui-button" disabled={Boolean(busy)} onClick={() => void act('reopen')}>REOPEN REVIEW</button>}
          {stage === 'reviewed' && <>
            <button className="ui-button" disabled={Boolean(busy)} onClick={() => void act('replay')}>REPLAY CURRENT PARSER</button>
            <button className="ui-button" disabled={Boolean(busy)} onClick={exportCase}>EXPORT REVIEWED CASE</button>
          </>}
        </div>
      </aside>
    </Modal>}
  </section>;
}
