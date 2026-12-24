import { useId, useState } from 'react';
import { useAccess } from './auth';

export default function PasswordSettings({ onDone, setup = false }: { setup?: boolean; onDone?: () => void }) {
  const access = useAccess();
  const requirementsId = useId();
  const [visible, setVisible] = useState(false);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  return <form className="password-settings" onSubmit={async event => {
    event.preventDefault();
    if (busy) return;
    setError(''); setSuccess(false);
    if (password !== confirm) { setError('Passwords do not match.'); return; }
    setBusy(true);
    try {
      await access.changePassword(setup ? undefined : current, password);
      setCurrent(''); setPassword(''); setConfirm(''); setSuccess(true); onDone?.();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Password could not be changed.'); }
    finally { setBusy(false); }
  }}>
    {!setup && <label>Current password<input type="password" autoComplete="current-password" value={current} onChange={event => setCurrent(event.target.value)} required disabled={busy} /></label>}
    <label>New password<input data-preserve-case type={visible ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} minLength={8} pattern="(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9]).{8,}" required disabled={busy} aria-describedby={requirementsId} /></label>
    <p id={requirementsId}>At least 8 characters, including uppercase and lowercase letters and a number.</p>
    <label>Confirm password<input data-preserve-case type={visible ? 'text' : 'password'} autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} required disabled={busy} /></label>
    {setup && <button type="button" className="ui-button" aria-pressed={visible}
      onClick={() => setVisible(!visible)}>{visible ? 'Hide password' : 'Show password'}</button>}
    {error && <p role="alert">{error}</p>}
    {success && <p role="status">Password changed.</p>}
    <button className="lime-control ui-button ui-button--primary" disabled={busy}>{setup ? (busy ? 'Saving…' : 'Save password') : busy ? 'Changing password…' : 'Change password'}</button>
  </form>;
}
