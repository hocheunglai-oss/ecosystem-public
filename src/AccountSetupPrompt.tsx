import { useState } from 'react';
import { accessRequest, useAccess } from './auth';
import { Modal } from './ui';
import PasswordSettings from './PasswordSettings';
import { PersonalDetails } from './ProfileMenu';
import { usePhoneChangeRequests } from './PhoneChangeRequests';
import { useTestWorkspace } from './TestWorkspace';

export default function AccountSetupPrompt() {
  const { user, refresh } = useAccess();
  const { dataMode } = useTestWorkspace();
  const { requests, loading, busy, error } = usePhoneChangeRequests();
  const [closed, setClosed] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const setup = user?.setup;
  if (!user || dataMode !== 'live') return null;
  if (confirmed) return <Modal title="Account setup" onClose={() => void refresh()}>
    <div className="setup-content users-access-editor"><strong role="status">Your account is ready</strong>
      <button className="ui-button ui-button--primary" onClick={() => void refresh()}>Continue</button></div>
  </Modal>;
  if (!setup) return <PasswordSuggestion />;
  if (closed) return <aside className="password-suggestion">
    <button className="ui-button" onClick={() => setClosed(false)}>Account setup</button></aside>;
  const pending = setup.pending || requests.some(r => r.userId === user.id && r.status === 'pending');
  async function confirm() {
    if (!user || !setup || saving || pending) return;
    setSaving(true);
    setFailure('');
    try {
      const result = await accessRequest<{confirmed: boolean}>('confirm-setup', {
        revision: user.revision, groups: setup.groups,
      });
      if (!result.confirmed) throw new Error('Please check your details again.');
      setConfirmed(true);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Confirmation failed.');
      await refresh();
    } finally { setSaving(false); }
  }
  return <Modal title="Account setup" kicker={setup.passwordChanged ? 'Step 2 of 2' : 'Step 1 of 2'}
    onClose={() => { if (!saving) setClosed(true); }}>
    <div className="setup-content users-access-editor personal-password">
      {!setup.passwordChanged ? <PasswordSettings /> :
        <PersonalDetails dispatcherTarget={null} setup={{groups: setup.groups, action:
          pending ? <button className="ui-button ui-button--primary" onClick={() => setClosed(true)}>Continue</button>
          : <button className="ui-button ui-button--primary" disabled={saving || loading || busy || !!error}
              onClick={() => void confirm()}>{saving ? 'Confirming…' : 'Confirm details'}</button>}} />}
      {failure && <p role="alert">{failure}</p>}
    </div>
  </Modal>;
}

function PasswordSuggestion() {
  const access = useAccess();
  const [dismissed, setDismissed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!access.user?.passwordChangeSuggested || dismissed) return null;
  return <>
    <aside className="password-suggestion" aria-label="Change password invitation">
      <strong>Change your password?</strong>
      <button className="lime-control" disabled={busy} onClick={() => setEditing(true)}>Change password</button>
      <button type="button" className="ui-button ui-button--secondary" disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try { await access.dismissPasswordPrompt(); setDismissed(true); }
        catch { setError('Could not save this preference. You can continue using ECO.'); }
        finally { setBusy(false); }
      }}>{busy ? 'Saving…' : 'Skip'}</button>
      {error && <span role="status">{error}</span>}
    </aside>
    {editing && <Modal title="Change password" onClose={() => setEditing(false)}>
      <PasswordSettings onDone={() => { setEditing(false); setDismissed(true); }} />
    </Modal>}
  </>;
}
