import { Eye, EyeOff } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useAccess } from './auth';

function PasswordField({ label, value, onChange, busy, requirements, reveal }: {
  label: string; value: string; onChange: (value: string) => void; busy: boolean; requirements?: string; reveal: boolean;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return <div className="password-field">
    <label htmlFor={id}>{label}</label>
    <input id={id} data-preserve-case type={visible ? 'text' : 'password'} autoComplete="new-password"
      value={value} onChange={event => onChange(event.target.value)} required disabled={busy}
      minLength={requirements ? 8 : undefined} pattern={requirements ? '(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9]).{8,}' : undefined}
      aria-describedby={requirements} />
    {reveal && <button type="button" className="icon-button" aria-controls={id}
      aria-label={(visible ? 'Hide ' : 'Show ') + (requirements ? 'password' : 'confirmation password')}
      onClick={() => setVisible(!visible)}><Icon aria-hidden="true" /></button>}
  </div>;
}

export default function PasswordSettings({ onDone, setup = false, exit }: {
  setup?: boolean; onDone?: () => void; exit?: ReactNode;
}) {
  const access = useAccess();
  const requirementsId = useId();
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
    <PasswordField label="New password" value={password} onChange={setPassword} busy={busy} requirements={requirementsId} reveal={setup} />
    <p id={requirementsId}>At least 8 characters, including uppercase and lowercase letters and a number.</p>
    <PasswordField label="Confirm password" value={confirm} onChange={setConfirm} busy={busy} reveal={setup} />
    {error && <p role="alert">{error}</p>}
    {success && <p role="status">Password changed.</p>}
    <div className={exit ? 'setup-actions' : 'password-save'}>
      {exit}
      <button className="lime-control ui-button ui-button--primary" disabled={busy}>{setup ? (busy ? 'Saving…' : 'Save password') : busy ? 'Changing password…' : 'Change password'}</button>
    </div>
  </form>;
}
