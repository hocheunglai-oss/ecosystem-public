import { LogOut } from "lucide-react";
import { lazy, Suspense, useRef, useState, type FormEvent } from "react";
import { normalizeAccessPhone, profileFields } from "../shared/access";
import { useAccess } from "./auth";
import { usePhoneChangeRequests } from "./PhoneChangeRequests";
import { WhatsAppRouteDetails } from "./WhatsAppRouteDetails";
import { useWaterBackground, useTimeZone } from './displayPreferences';
import { offices as zoneOffices, zoneLabel } from './lib/localTime';
import { useTestWorkspace } from './TestWorkspace';
import "./personal-details.css";

export function ProfileMenu({ onSignOut }: { onSignOut: () => void }) {
  return <div className="hud-personal-menu">
    <button type="button" className="hud-profile-toggle ui-button--entry" aria-label="Sign out" title="Sign out" onClick={onSignOut}>
      <LogOut size={18} />
    </button>
  </div>;
}

const phoneField = 'WhatsApp phone';
const fields = [phoneField, ...profileFields] as const;
type ChangeField = typeof fields[number];

const SpeedBoardSetup = lazy<React.ComponentType>(() => import('./SpeedBoardSetup')
  .catch(() => ({ default: () => 'Refresh ECO to load Speed Board.' })));

export function PersonalDetails({ dispatcherTarget, setup }: { dispatcherTarget: HTMLDivElement | null;
  setup?: { groups: string[]; action: React.ReactNode } }) {
  const { user: realUser } = useAccess();
  const { dataMode } = useTestWorkspace();
  const { requests, loading, error: loadError, busy, submitRequest, submitDetail, offices, refresh } = usePhoneChangeRequests();
  const [field, setField] = useState<ChangeField | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const requestId = useRef(crypto.randomUUID());
  if (!realUser) return null;
  const ownRequests = requests.filter(request => request.userId === realUser.id);
  const outstanding = ownRequests.filter(request => request.status === 'pending');
  const pending = outstanding.find(request => !request.field || request.field === phoneField);
  const latest = ownRequests.filter(request => !request.field || request.field === phoneField).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))[0];
  const readOnly = dataMode !== 'live';
  const phoneUnavailable = Boolean(pending || loadError || loading || busy);
  const isPhone = field === phoneField;

  function edit(next: ChangeField | null) {
    setField(next);
    setValue('');
    setError('');
    setNotice('');
    requestId.current = crypto.randomUUID();
  }
  async function requestChange(event: FormEvent) {
    event.preventDefault();
    if (!field || !realUser || submitting || readOnly || (isPhone && phoneUnavailable)) return;
    const proposed = isPhone ? normalizeAccessPhone(value) : value.trim();
    const current = { Name: realUser.displayName, Office: realUser.officeName, Email: realUser.email,
      [phoneField]: realUser.phone, 'SPC WhatsApp group': null }[field];
    if (isPhone && !/^\+[1-9][0-9]{6,14}$/.test(proposed)) {
      setError('Enter an international number, including + and the country code.');
      return;
    }
    if (!proposed || proposed.toLowerCase() === current?.toLowerCase()) {
      setError(isPhone ? 'Enter a different phone number.' : 'Enter a different value.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      if (isPhone) {
        await submitRequest(requestId.current, proposed);
      } else {
        await submitDetail(requestId.current, field, proposed);
      }
      edit(null);
      if (!isPhone) setNotice('Change requested. Awaiting admin review.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Change could not be requested.');
    } finally {
      setSubmitting(false);
    }
  }
  return <section className="personal-details" aria-label="Personal details">
    <h2>Personal details</h2>
    <dl className="personal-identity">
      <div><dt>Name</dt><dd>{realUser.displayName}</dd></div>
      <div><dt>Office</dt><dd>{realUser.officeName}</dd></div>
      <div><dt>Email</dt><dd data-email-value>{realUser.email}</dd></div>

      <div className="personal-phone"><dt>WhatsApp phone</dt><dd>
        <span className="personal-phone-value">{realUser.phone || "—"}</span>
        {pending && <p className="personal-phone-status" role="status"><strong>Awaiting admin approval</strong><span>{pending.requestedPhone}</span></p>}
        {!pending && !field && latest && latest.status !== 'approved' && <p className="personal-phone-status"><strong>{latest.status === 'declined' ? 'Declined' : 'Request superseded'}</strong><span>{latest.requestedPhone}</span></p>}
        {loadError && <div className="personal-phone-error" role="alert"><p>{loadError}</p><button type="button" className="ui-button" disabled={busy} onClick={() => void refresh()}>Refresh</button></div>}
      </dd></div>
      {setup ? setup.groups.length > 0 && <div><dt>SPC WhatsApp group</dt>
        {setup.groups.map(group => <dd key={group} data-preserve-case>{group}</dd>)}</div>
        : <WhatsAppRouteDetails key={realUser.id} target={realUser.isSpcTrader ? dispatcherTarget : null} />}
    </dl>
    {outstanding.filter(request => request.field && request.field !== phoneField).map(request =>
      <p className="personal-phone-status" key={request.id}><strong>{request.field} · Pending</strong>
        <span data-preserve-case>{request.currentValue} → {request.requestedValue}</span></p>)}
    {notice && <p className="personal-phone-status" role="status">{notice}</p>}
    {field ? <form className="personal-phone-form" onSubmit={requestChange}>
      <label>Request change
        <select value={field} disabled={submitting || readOnly} onChange={event => edit(event.target.value as ChangeField)}>
          {fields.map(name => <option key={name} disabled={name === phoneField ? phoneUnavailable : outstanding.some(r => r.field === name)}>{name}</option>)}
        </select>
      </label>
      <label>New {field}
        {field === 'Office' ? <select aria-label="New Office" required value={value} onChange={event => {
          setValue(event.target.value); requestId.current = crypto.randomUUID(); setError('');
        }} disabled={submitting || readOnly}>
          <option value="">—</option>
          {offices.filter(name => name !== realUser.officeName).map(name => <option key={name}>{name}</option>)}
        </select> : <input key={field} type={isPhone ? 'tel' : field === 'Email' ? 'email' : 'text'}
          autoComplete={isPhone ? 'tel' : 'off'} required maxLength={field === 'Name' ? 120 : 254} value={value}
          disabled={submitting || readOnly || (isPhone && phoneUnavailable)}
          onChange={event => { setValue(event.target.value); setError(''); requestId.current = crypto.randomUUID(); }}
          onBlur={() => { if (isPhone) setValue(normalizeAccessPhone); }} />}
      </label>
      {error && <p className="personal-phone-error" role="alert">{error}</p>}
      <div className="personal-phone-actions">
        <button type="button" className="ui-button" disabled={submitting} onClick={() => edit(null)}>Cancel</button>
        <button type="submit" className="ui-button ui-button--primary" disabled={submitting || readOnly || (isPhone && phoneUnavailable)}>{submitting ? 'Submitting…' : 'Submit request'}</button>
      </div>
    </form> : <>
      <div className="personal-phone-actions">
      <button type="button" className="ui-button" disabled={readOnly || loading}
        onClick={() => edit(fields.find(name => name === phoneField ? !phoneUnavailable : !outstanding.some(r => r.field === name)) ?? null)}>Request change</button>
      {setup?.action}</div>
    </>}
  </section>;
}

export function SpcTools({ setDispatcherTarget }: { setDispatcherTarget: (target: HTMLDivElement | null) => void }) {
  const { user: realUser } = useAccess();
  const { dataMode } = useTestWorkspace();
  if (dataMode !== 'live' || !realUser?.isActive || !realUser.isSpcTrader) return null;
  return <section className="personal-spc" aria-labelledby="board-heading">
    <h2 id="board-heading">Speed Board for Chrome</h2>
    <Suspense fallback={null}><SpeedBoardSetup /></Suspense>
    <div className="dispatcher-setup" ref={setDispatcherTarget} />
  </section>;
}

export function Preferences() {
  const { background, chooseBackground, canChooseBackground } = useWaterBackground();
  const { office, override, chooseTimeZone, editable } = useTimeZone();
  return <section className="personal-preferences" aria-label="Preferences">
    <h2>Preferences</h2>
    <div>
      <label className="background-choice">
        <span>Background</span>
        <select aria-label="Background" value={background} disabled={!canChooseBackground}
          onChange={event => chooseBackground(event.target.value)}>
          <option value="watercolour">STANDING OVER WAVES</option>
          <option value="diffuse">GRAINY TIDAL</option>
        </select>
      </label>
      <label className="background-choice">
        <span>Time zone</span>
        <select aria-label="Time zone" value={override} disabled={!editable}
          onChange={event => chooseTimeZone(event.target.value)}>
          <option value="">Office · {zoneLabel(office)}</option>
          {[...zoneOffices].map(([name, zone]) => <option key={zone} value={zone}>{name} · {zoneLabel(zone)}</option>)}
          {override && ![...zoneOffices.values()].includes(override) && <option value={override}>{zoneLabel(override)}</option>}
        </select>
      </label>
    </div>
  </section>;
}
