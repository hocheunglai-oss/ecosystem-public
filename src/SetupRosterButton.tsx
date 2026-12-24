import { useEffect, useState } from 'react';
import type { SetupRoster } from '../shared/access';
import { accessRequest } from './auth';
import { Modal } from './ui';
import { useTestWorkspace } from './TestWorkspace';

export function SetupRosterButton({ disabled }: { disabled: boolean }) {
  const { dataMode } = useTestWorkspace();
  const [open, setOpen] = useState(false);
  if (dataMode !== 'live') return null;
  return <>
    <button className="ui-button" disabled={disabled} onClick={() => setOpen(true)}>Account setup</button>
    {open && <Roster close={() => setOpen(false)} />}
  </>;
}

function Roster({ close }: { close: () => void }) {
  const [items, setItems] = useState<SetupRoster['items']>([]);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const [notice, setNotice] = useState('');
  const ready = items.filter(i => !i.state.started);
  const waiting = items.filter(i => i.state.started && !i.state.complete && !i.state.pending);
  const complete = items.filter(i => i.state.complete);
  const pending = items.filter(i => i.state.started && !i.state.complete && i.state.pending);
  async function load(start?: string[]) {
    setBusy(true);
    setNotice('');
    try {
      const result = await accessRequest<SetupRoster>('setup-roster', start ? {start} : undefined);
      setItems(result.items);
      setReview(false);
      if (start) setNotice('Setup enabled. No emails sent.');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'Refresh and try again.');
      setReview(false);
    } finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, []);
  async function copy(list: SetupRoster['items']) {
    try {
      await navigator.clipboard.writeText(list.map(i => i.email).join('; '));
      setNotice(list.length + ' addresses copied for Outlook.');
    } catch { setNotice('Could not copy addresses.'); }
  }
  return <Modal title="Account setup" wide onClose={() => { if (!busy) close(); }}>
    <div className="setup-content users-access-editor">
      <div className="personal-phone-actions">
        <strong>Ready {ready.length} · Incomplete {waiting.length} · Pending approval {pending.length} · Complete {complete.length}</strong>
        <button className="ui-button" disabled={busy} onClick={() => void load()}>Refresh</button>
      </div>
      <div className="personal-phone-actions">
        <button className="ui-button" disabled={busy || !ready.length} onClick={() => void copy(ready)}>Copy ready emails</button>
        <button className="ui-button" disabled={busy || !waiting.length} onClick={() => void copy(waiting)}>Copy incomplete emails</button>
        {!review && <button className="ui-button ui-button--primary" disabled={busy || !ready.length}
          onClick={() => setReview(true)}>Review rollout ({ready.length})</button>}
      </div>
      {review && <div className="personal-phone-actions">
        <strong>Enable setup for these {ready.length} accounts? You send the email in Outlook.</strong>
        <button className="ui-button" disabled={busy} onClick={() => setReview(false)}>Cancel</button>
        <button className="ui-button ui-button--primary" disabled={busy} onClick={() => void load(ready.map(i => i.id))}>Enable setup</button>
      </div>}
      {notice && <p role="status">{notice}</p>}
      <div className="setup-list users-access-list">{(review ? ready : items).map(({id, name, email, state}) =>
        <div key={id} className="users-access-actions users-access-editor-title users-access-message"><div className="users-access-identity"><strong>{name}</strong><small data-email-value>{email}</small></div>
          <span>Password · {state.passwordChanged ? 'Confirmed' : 'Pending'}</span>
          <strong>{!state.started ? 'Ready' : state.complete ? (state.pending ? 'Complete · Pending approval' : 'Complete') : state.pending ? 'Pending approval'
            : state.passwordChanged ? 'Confirm details' : 'Change password'}</strong></div>)}</div>
    </div>
  </Modal>;
}
