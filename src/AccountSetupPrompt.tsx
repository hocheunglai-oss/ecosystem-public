import { useState } from 'react';
import { accessRequest, useAccess } from './auth';
import { Modal } from './ui';
import { PasswordSettings, PasswordSuggestion } from './PasswordSettings';
import { PersonalDetails } from './ProfileMenu';
import { usePhoneChangeRequests } from './PhoneChangeRequests';
import { useTestWorkspace } from './TestWorkspace';
import './account-setup.css';

export function AccountSetupPrompt() {
  const { user, refresh } = useAccess();
  const { dataMode } = useTestWorkspace();
  const { requests, loading, busy, error } = usePhoneChangeRequests();
  const [closed, setClosed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [failure, setFailure] = useState('');
  const setup = user?.setup;
  if (!user || dataMode !== 'live') return null;
  if (done) return <Modal title="Account setup" onClose={() => setDone(false)}>
    <div className="setup-content"><strong role="status">Your account is ready</strong>
      <button className="ui-button ui-button--primary" onClick={() => setDone(false)}>Continue</button></div>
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
      await refresh();
      setDone(true);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Confirmation failed.');
      await refresh();
    } finally { setSaving(false); }
  }
  return <Modal title="Account setup" kicker={setup.passwordChanged ? 'Step 2 of 2' : 'Step 1 of 2'}
    onClose={() => { if (!saving) setClosed(true); }}>
    <div className="setup-content">
      {!setup.passwordChanged ? <PasswordSettings /> :
        <PersonalDetails dispatcherTarget={null} setup={{groups: setup.groups, action:
          pending ? <button className="ui-button ui-button--primary" onClick={() => setClosed(true)}>Continue</button>
          : <button className="ui-button ui-button--primary" disabled={saving || loading || busy || !!error}
              onClick={() => void confirm()}>{saving ? 'Confirming…' : 'Confirm details'}</button>}} />}
      {failure && <p role="alert">{failure}</p>}
    </div>
  </Modal>;
}
