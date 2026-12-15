import { useEffect, useRef, useState } from 'react';
import type { CommercialEnquirySummary } from '../shared/commercialEnquiries';
import type { FixtureAssignment, FixtureOptions } from '../shared/fixtureWorkflow';
import { fixtureSchedule } from './lib/fixtureSchedule';
import { fixtureApi } from './lib/commercialEnquiryApi';
import { Field, Modal } from './ui';

function useFixtureOptions() {
  const [options, setOptions] = useState<FixtureOptions>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    void fixtureApi.options(abort.signal).then(result => { if (!abort.signal.aborted) setOptions(result); }).catch(failure => {
      if (!abort.signal.aborted) setError((failure as Error).message);
    });
    return () => abort.abort();
  }, [attempt]);
  return { options, error, retry: () => setAttempt(value => value + 1) };
}
export function useSubmission() {
  const request = useRef<{ body: string; id: string } | undefined>(undefined);
  return (input: object) => {
    const body = JSON.stringify(input);
    if (request.current?.body !== body) request.current = { body, id: crypto.randomUUID() };
    return request.current.id;
  };
}

type StemActions = { onClose: () => void; onSaved: () => void };
type PendingStem = Awaited<ReturnType<typeof fixtureApi.pending>>;

export function PendingFixture({ id, vessel, onClose, onSaved }: StemActions & { id: string; vessel: string }) {
  const [pending, setPending] = useState<PendingStem>();
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    void fixtureApi.pending(id, abort.signal).then(result => {
      if (!abort.signal.aborted) setPending(result);
    }).catch(failure => { if (!abort.signal.aborted) setError((failure as Error).message); });
    return () => abort.abort();
  }, [id]);
  if (!pending) return <Modal title="STEM" onClose={onClose}><div className="fixture-dialog">
    {error ? <p role="alert">{error}</p> : <p role="status">LOADING…</p>}
  </div></Modal>;
  if (pending.fixture.status === 'cancelled') {
    return <PendingFixtureCancellation fixture={pending.fixture} vessel={vessel} onClose={onClose} onSaved={onSaved} />;
  }
  return <FixtureHandoff enquiry={{ id: pending.enquiryId, vessel, fixture: pending.fixture }} onClose={onClose} onSaved={onSaved} />;
}

export function FixtureHandoff({ enquiry, onClose, onSaved }: StemActions & {
  enquiry: Pick<CommercialEnquirySummary, 'id' | 'vessel' | 'createdAt' | 'eta'> | { id: string; vessel: string; fixture: FixtureAssignment };
}) {
  const selection = useFixtureOptions();
  const prior = 'fixture' in enquiry ? enquiry.fixture : undefined;
  const [schedule] = useState(() => 'fixture' in enquiry ? enquiry.fixture : fixtureSchedule(enquiry));
  const [supplierTraderId, setSupplierTraderId] = useState(prior?.supplierTraderId ?? '');
  const [etaReviewed, setEtaReviewed] = useState(schedule?.etaReviewed ?? false);
  const [cancelling, setCancelling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submission = useSubmission();
  const early = schedule && schedule.eta < schedule.date;
  const valid = schedule && (!early || etaReviewed) && supplierTraderId !== prior?.supplierTraderId
    && selection.options?.traders.some(trader => trader.id === supplierTraderId);

  async function save() {
    if (!valid || busy || !schedule) return;
    setBusy(true); setError('');
    const { date, eta, etaEnd, etaKind } = schedule;
    const input = { action: 'assign' as const, dataMode: 'live' as const, enquiryId: enquiry.id,
      expectedRevision: prior?.revision ?? 0, supplierTraderId, date, eta, etaEnd, etaKind, etaReviewed };
    try {
      await fixtureApi.assign({ ...input, requestId: submission(input) });
      onSaved();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  if (prior && cancelling) return <PendingFixtureCancellation fixture={prior} vessel={enquiry.vessel}
    onClose={() => setCancelling(false)} onSaved={onSaved} />;

  return <Modal title="STEM" onClose={() => { if (!busy) onClose(); }}>
    <form className="fixture-dialog" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h3>{enquiry.vessel}</h3>
      {selection.error && <p role="alert">{selection.error} <button type="button" className="ui-button ui-button--secondary" onClick={selection.retry}>RETRY</button></p>}
      {error && <p className="record-sheet__error" role="alert">{error}</p>}
      <Field label="SUPPLIER TRADER"><select aria-label="SUPPLIER TRADER" required value={supplierTraderId} disabled={busy || !selection.options}
        onChange={event => setSupplierTraderId(event.target.value)}>
        <option value="">SELECT SUPPLIER TRADER</option>
        {selection.options?.traders.map(trader => <option key={trader.id} value={trader.id}>{trader.name} · {trader.office}</option>)}
      </select></Field>
      {!schedule && <p role="alert" className="record-sheet__error">CHECK THE ENQUIRY ETA BEFORE STEM.</p>}
      {early && !schedule.etaReviewed && <label className="fixture-dialog__check"><input type="checkbox" checked={etaReviewed} disabled={busy}
        onChange={event => setEtaReviewed(event.target.checked)} /> CONFIRM ETA BEFORE FIXTURE DATE</label>}
      <footer className="modal-actions">
        {prior && <button type="button" className="ui-button ui-button--danger" disabled={busy} onClick={() => setCancelling(true)}>CANCEL STEM</button>}
        <button className="ui-button ui-button--primary" disabled={!valid || busy}>{busy ? 'SAVING…' : 'SAVE'}</button>
      </footer>
    </form>
  </Modal>;
}

function PendingFixtureCancellation({ fixture, vessel, onClose, onSaved }: StemActions & {
  fixture: FixtureAssignment; vessel: string;
}) {
  const reinstating = fixture.status === 'cancelled';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submission = useSubmission();
  async function save() {
    if (busy) return;
    setBusy(true); setError('');
    const input = { dataMode: 'live' as const, id: fixture.id, expectedRevision: fixture.revision,
      action: reinstating ? 'reinstate' as const : 'cancel' as const };
    try {
      const result = await fixtureApi.changeCancellation({ ...input, requestId: submission(input) });
      if (result) onSaved();
    } catch (failure) {
      setError((failure as Error).message);
    } finally { setBusy(false); }
  }
  return <Modal title={reinstating ? 'REINSTATE' : 'CANCEL STEM'} onClose={() => { if (!busy) onClose(); }}>
    <form className="fixture-dialog" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h3>{vessel}</h3>
      {error && <p role="alert" className="record-sheet__error">{error}</p>}
      <footer className="modal-actions">
        <button type="button" className="ui-button ui-button--secondary" onClick={onClose} disabled={busy}>BACK</button>
        <button className={`ui-button ui-button--${reinstating ? 'primary' : 'danger'}`} disabled={busy}>
          {reinstating ? 'REINSTATE' : 'CONFIRM CANCELLATION'}
        </button>
      </footer>
    </form>
  </Modal>;
}
