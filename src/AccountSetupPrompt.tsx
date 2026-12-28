import { useState, type ReactNode } from 'react';
import { normalizeAccessPhone } from '../shared/access';
import { accessRequest, useAccess } from './auth';
import { Modal } from './ui';
import PasswordSettings from './PasswordSettings';
import { usePhoneChangeRequests } from './PhoneChangeRequests';
import { useTestWorkspace } from './TestWorkspace';
import { useTheme } from './theme';
import { FlowingWaterBackground } from './FlowingWaterBackground';
import { useWaterBackground } from './displayPreferences';

export default function AccountSetupPrompt() {
  const { user } = useAccess();
  const { dataMode } = useTestWorkspace();
  if (!user || dataMode !== 'live') return null;
  return user.setup ? <RequiredSetup /> : <PasswordSuggestion />;
}

function RequiredSetup() {
  const { user, refresh, signOut } = useAccess();
  const { background } = useWaterBackground();
  useTheme({ marine: false, background: 'flowing' });
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  if (!user?.setup) return null;
  const exit = <button type="button" className="ui-button setup-sign-out"
    onClick={() => void signOut().catch(() => setError('Sign out failed. Try again.'))}>Sign out</button>;
  return <div className="immersive-app is-signed-in" data-design="flowing-water">
    <FlowingWaterBackground background={background} paused />
    <Modal title="Account setup" kicker={user.setup.passwordChanged ? 'Step 2 of 2' : 'Step 1 of 2'}>
      <div className="setup-content users-access-editor personal-password">
        {confirmed ? <><strong role="status">Your account is ready</strong>
          <button className="ui-button ui-button--primary" onClick={() => void refresh()}>Continue</button></>
          : !user.setup.passwordChanged ? <PasswordSettings setup={!user.isAdmin} exit={exit} />
          : <SetupDetails exit={exit} done={() => setConfirmed(true)} />}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  </div>;
}

const phone = 'WhatsApp phone';
const group = 'SPC WhatsApp group';
function SetupDetails({ done, exit }: { done: () => void; exit: ReactNode }) {
  const { user, refresh } = useAccess();
  const changes = usePhoneChangeRequests();
  const [draft, setDraft] = useState<Record<string, { value: string; id: string }> | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  if (!user?.setup) return null;
  const { revision, setup: { groups } } = user;
  const details = { Name: user.displayName, Office: user.officeName, Email: user.email,
    [phone]: user.phone || '', [group]: groups.join(' / ') };
  type Field = keyof typeof details;
  const fields = (Object.keys(details) as Field[]).filter(f => f !== group || groups.length);
  const pending = changes.requests.filter(r => r.userId === user.id && r.status === 'pending');
  const request = (field: Field) => pending.find(r => (r.field || phone) === field);
  const editable = fields.filter(f => !request(f));
  const value = (f: Field) => draft?.[f]?.value ?? details[f];
  const proposed = (f: Field) => f === phone ? normalizeAccessPhone(value(f)) : value(f).trim();
  const changed = editable.filter(f => draft?.[f] && proposed(f).toLowerCase() !== details[f].toLowerCase());
  const blocked = saving || changes.loading || changes.busy || !!changes.error;

  async function save() {
    if (blocked) return;
    setSaving(true);
    setFailure('');
    try {
      if (draft) {
        if (changed.includes(phone) && !/^\+[1-9][0-9]{6,14}$/.test(proposed(phone)))
          throw new Error('Enter an international number, including + and the country code.');
        for (const f of changed) {
          const { id } = draft[f];
          if (f === phone) await changes.submitRequest(id, proposed(f));
          else await changes.submitDetail(id, f, proposed(f));
        }
        setDraft(null);
      } else {
        const result = await accessRequest<{confirmed: boolean}>('confirm-setup', {
          revision, groups, pending: pending.map(r => r.id).sort(),
        });
        if (!result.confirmed) throw new Error('Please check your details again.');
        done();
      }
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Please try again.');
      if (!draft) await Promise.all([refresh(), changes.refresh()]);
    } finally { setSaving(false); }
  }

  return <section className="personal-details">
    <h2>Personal details</h2>
    {draft ? <form className="personal-phone-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      {editable.map(f => {
        const update = (next: string) => {
          setDraft({ ...draft, [f]: { value: next, id: crypto.randomUUID() } });
          setFailure('');
        };
        return <label key={f}>{f}
          {f === 'Office' ? <select disabled={blocked} value={value(f)} onChange={e => update(e.target.value)}>
            {[...new Set([details.Office, ...changes.offices])].map(o => <option key={o}>{o}</option>)}
          </select> : <input type={f === phone ? 'tel' : f === 'Email' ? 'email' : 'text'}
            data-preserve-case={f === group || undefined} autoComplete="off" disabled={blocked}
            required={!!details[f]} maxLength={f === 'Name' ? 120 : 254} value={value(f)}
            onChange={e => update(f === phone ? normalizeAccessPhone(e.target.value) : e.target.value)} />}
        </label>;
      })}
      <div className="setup-actions">
        {exit}
        <button type="button" className="ui-button" disabled={saving} onClick={() => { setDraft(null); setFailure(''); }}>Cancel</button>
        <button className="ui-button ui-button--primary" disabled={blocked || !changed.length}>{saving ? 'Submitting…' : 'Submit request'}</button>
      </div>
    </form> : <>
      <dl className="personal-identity">{fields.map(f => {
        const r = request(f);
        return <div key={f}><dt>{f}</dt><dd>
          <span data-preserve-case={f === group || f === 'Email' || undefined}>{details[f] || '—'}</span>
          {r && <p className="personal-phone-status"><strong>Pending approval</strong>
            <span data-preserve-case>{r.requestedValue || r.requestedPhone}</span></p>}
        </dd></div>;
      })}</dl>
      <div className="setup-actions">
        {exit}
        {!!editable.length && <button className="ui-button" disabled={blocked} onClick={() => { setDraft({}); setFailure(''); }}>Request change</button>}
        <button className="ui-button ui-button--primary" disabled={blocked} onClick={() => void save()}>
          {saving ? 'Confirming…' : pending.length && editable.length ? 'Confirm other details' : 'Confirm details'}</button>
      </div>
    </>}
    {changes.error && <p role="alert">{changes.error} <button className="ui-button" onClick={() => void changes.refresh()}>Refresh</button></p>}
    {failure && <p role="alert">{failure}</p>}
  </section>;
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
