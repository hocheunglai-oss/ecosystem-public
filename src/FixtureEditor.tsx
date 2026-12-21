import { useCallback, useState } from 'react';
import { X } from 'lucide-react';
import type {
  FixtureCancellationChange, FixtureHistoryItem, FixtureRegisterChange, FixtureRegisterEditor, FixtureRegisterFields, FixtureRegisterLine,
} from '../shared/fixtureHistory';
import { fixtureEtaRange, fixtureEtaTo, fixtureGrades } from '../shared/fixtureWorkflow';
import { parseProductQuantity } from '../shared/productQuantity';
import { fixtureApi } from './lib/commercialEnquiryApi';
import { useFixtureData, useFixtureWrite } from './FixtureDialogs';
import { Field, Modal } from './ui';

type EditorLine = FixtureRegisterLine & { key: string };
type EditorAction = Exclude<FixtureRegisterChange['action'], 'restore'> | 'cancel' | 'reinstate';
const hongKongTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Hong_Kong', dateStyle: 'medium', timeStyle: 'short' });
const lineColumns = ['GRADE', 'QUANTITY (MT)', 'SUPPLIER', 'ACCOUNT', 'BUY PRICE', 'BARGING'] as const;
const newLine = (accountId: string): EditorLine => ({ key: crypto.randomUUID(), grade: 'VLSFO',
  quantity: '', supplierId: '', accountId, price: '', barging: '', cancelled: false });

function FixtureEditorForm({ editor, onClose, onChanged }: {
  editor: FixtureRegisterEditor; onClose: () => void; onChanged: (action: EditorAction) => void;
}) {
  const { item } = editor;
  const pending = item.status === 'pending' && !item.cancelled;
  const defaultAccount = pending ? editor.accounts.find(account => account.name.trim().toUpperCase() === 'SINGAPORE')?.id ?? '' : '';
  const [fields, setFields] = useState(() => editor.fields);
  const [etaTo, setEtaTo] = useState(() => fixtureEtaTo(editor.fields));
  const [lines, setLines] = useState<EditorLine[]>(() => editor.fields.lines.map(line => ({ ...line, accountId: line.accountId || defaultAccount, key: crypto.randomUUID() })));
  const [action, setAction] = useState<EditorAction>('update');
  const [reviewed, setReviewed] = useState(false);
  const { busy, error, save, clearError } = useFixtureWrite();
  const early = Boolean(fields.eta && fields.eta < fields.date);
  const range = fixtureEtaRange(fields.eta, etaTo);
  const status = item.cancelled ? 'CANCELLED' : item.status?.toUpperCase();
  const scheduleInvalid = !range || (early && !fields.etaReviewed);
  const publishing = editor.canConfirm || item.status === 'confirmed';
  const quantities = publishing ? lines.map(line => parseProductQuantity(line.quantity)) : [];
  const unusual = quantities.some((amount, index) => {
    const { min, max } = editor.quantityReview[lines[index].grade];
    return amount && amount.min === amount.max && (amount.min < min || amount.max > max);
  });
  const checks = lines.map((line, index) => {
    const quantity = quantities[index];
    const price = Number(line.price.replaceAll(',', ''));
    return {
      quantity: !quantity || quantity.min !== quantity.max || quantity.max > 1_000_000,
      supplier: !editor.suppliers.some(supplier => supplier.id === line.supplierId),
      account: !editor.accounts.some(account => account.id === line.accountId),
      price: !/^(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?$/.test(line.price.trim()) || !(price > 0 && price <= 1_000_000),
    };
  });
  const incomplete = !lines.length || checks.some(check => Object.values(check).some(Boolean));
  const publishingBlocked = incomplete || (unusual && !reviewed);
  const change = (patch: Partial<FixtureRegisterFields>) => setFields(current => ({ ...current, ...patch }));
  function updateLine(key: string, patch: Partial<FixtureRegisterLine>) {
    setReviewed(false);
    setLines(current => current.map(line => line.key === key ? { ...line, ...patch } : line));
  }
  function stage(next: EditorAction) { setAction(next); clearError(); }

  function submit(operation: EditorAction) {
    const base = { dataMode: 'live' as const, id: item.id, version: editor.version };
    let write: FixtureRegisterChange | Extract<FixtureCancellationChange, { version: string }>;
    if (operation === 'update' || operation === 'complete') {
      if (!range || scheduleInvalid || (publishing && publishingBlocked)) return;
      write = { ...base, action: operation, fields: { ...fields, ...range, vessel: fields.vessel.trim(),
        lines: lines.map(({ key: _key, ...line }) => line) }, quantityReviewed: reviewed };
    } else write = { ...base, action: operation };
    void save(write, fixtureApi.edit, () => { onChanged(operation); onClose(); });
  }

  const confirmation = action === 'delete' || action === 'cancel';
  return <Modal title="EDIT FIXTURE" onClose={() => { if (!busy) onClose(); }} wide>
    <form className="fixture-dialog fixture-editor" onSubmit={event => {
      event.preventDefault();
      if (confirmation) return;
      submit(editor.canConfirm ? 'complete' : 'update');
    }}>
      <fieldset hidden={confirmation} disabled={busy || confirmation}>
        <dl className="fixture-editor__metadata">
          <div><dt>SUPPLIER TRADER</dt><dd>{item.supplierTrader}{item.supplierOfficeCode && ` (${item.supplierOfficeCode})`}</dd></div>
          <div><dt>BUYER TRADER</dt><dd>{item.buyerTrader}{item.buyerOfficeCode && ` (${item.buyerOfficeCode})`}</dd></div>
          {editor.reference && <div><dt>REFERENCE</dt><dd>{editor.reference}</dd></div>}
          {status && <div><dt>STATUS</dt><dd className={status === 'PENDING' ? 'badge amber fixture-pending-status' : status === 'CANCELLED' ? 'fixture-cancelled' : undefined}>{status}</dd></div>}
          {item.cancellation && <>
            <div><dt>CANCELLED BY</dt><dd>{item.cancellation.by}</dd></div>
            <div><dt>CANCELLED AT</dt><dd>{hongKongTime.format(new Date(item.cancellation.at))} HKT</dd></div>
          </>}
        </dl>
        <div className="fixture-editor__booking">
          <Field label="VESSEL"><input required maxLength={240} aria-label="VESSEL" value={fields.vessel} onChange={event => change({ vessel: event.target.value })} /></Field>
          <Field label="IMO"><input inputMode="numeric" maxLength={7} pattern="[0-9]{7}" aria-label="IMO" value={fields.imo} onChange={event => change({ imo: event.target.value })} /></Field>
          <Field label="DATE"><input required type="date" aria-label="DATE" value={fields.date} onChange={event => change({ date: event.target.value, etaReviewed: false })} /></Field>
          <Field label="ETA FROM"><input required={Boolean(item.status)} type="date" aria-label="ETA FROM" value={fields.eta ?? ''} onChange={event => {
            if (fields.eta && fields.eta === etaTo) setEtaTo(event.target.value);
            change({ eta: event.target.value || null, etaReviewed: false });
          }} /></Field>
          <Field label="ETA TO"><input type="date" aria-label="ETA TO" min={fields.eta ?? undefined} value={etaTo}
            onChange={event => setEtaTo(event.target.value)} /></Field>
        </div>
        {early && <label className="fixture-dialog__check"><input type="checkbox" checked={fields.etaReviewed}
          onChange={event => change({ etaReviewed: event.target.checked })} /> CONFIRM ETA BEFORE FIXTURE DATE</label>}
        <table data-pending={pending || undefined} className="fixture-editor__lines" aria-label="SUPPLY LINES">
          <thead><tr>{lineColumns.map(label => <th key={label} scope="col">{label}</th>)}<th scope="col" aria-label="Remove line" /></tr></thead>
          <tbody>{lines.map((line, index) => {
            const num = index + 1;
            const legacyAccount = line.accountId.startsWith('@') ? line.accountId.slice(1) : '';
            return <tr key={line.key}>
              <td><Field label="GRADE"><select aria-label={`Grade ${num}`} value={line.grade} onChange={event => updateLine(line.key, { grade: event.target.value as FixtureRegisterLine['grade'] })}>
                {fixtureGrades.map(grade => <option key={grade}>{grade}</option>)}
              </select></Field>{line.cancelled && !item.cancelled && !item.sourceReinstated && <small className="fixture-cancelled">CANCELLED</small>}</td>
              <td><Field label="QUANTITY (MT)"><input aria-label={`Quantity ${num}`} required={publishing} aria-invalid={publishing && checks[index].quantity} inputMode="decimal" maxLength={80} value={line.quantity}
                onChange={event => updateLine(line.key, { quantity: event.target.value })} /></Field></td>
              <td><Field label="SUPPLIER"><select aria-label={`Supplier ${num}`} required={publishing} aria-invalid={publishing && checks[index].supplier} value={line.supplierId} onChange={event => updateLine(line.key, { supplierId: event.target.value })}>
                <option value="">SELECT SUPPLIER</option>{editor.suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
              </select></Field></td>
              <td><Field label="ACCOUNT"><select aria-label={`Account ${num}`} required={publishing} aria-invalid={publishing && checks[index].account} value={line.accountId} onChange={event => updateLine(line.key, { accountId: event.target.value })}>
                <option value="">SELECT ACCOUNT</option>{legacyAccount && <option value={line.accountId}>{legacyAccount}</option>}
                {editor.accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select></Field></td>
              <td><Field label="BUY PRICE"><input aria-label={`Buy price ${num}`} required={publishing} aria-invalid={publishing && checks[index].price} inputMode="decimal" maxLength={120} value={line.price}
                onChange={event => updateLine(line.key, { price: event.target.value })} /></Field></td>
              <td><Field label="BARGING"><input aria-label={`Barging ${num}`} inputMode="decimal" maxLength={120} value={line.barging}
                onChange={event => updateLine(line.key, { barging: event.target.value })} /></Field></td>
              <td><button type="button" className="ui-button--icon ui-button--secondary" aria-label={`Remove line ${num}`} onClick={() => {
                setReviewed(false);
                setLines(current => current.filter(row => row.key !== line.key));
              }}><X size={16} aria-hidden="true" /></button></td>
            </tr>;
          })}</tbody>
        </table>
        <button type="button" className="ui-button ui-button--secondary" disabled={lines.length >= 30}
          onClick={() => { setReviewed(false); setLines(current => [...current, newLine(defaultAccount)]); }}>ADD LINE</button>
        {unusual && <label className="fixture-dialog__check"><input type="checkbox" checked={reviewed}
          onChange={event => setReviewed(event.target.checked)} /> CONFIRM UNUSUAL QUANTITIES</label>}
      </fieldset>
      {confirmation && <p>{action === 'delete'
        ? `DELETE ${item.vessel} FROM FIXTURES? ONLY AN ADMINISTRATOR CAN RECOVER IT.`
        : `MARK ${item.vessel} AS CANCELLED? THE RECORD WILL STAY IN FIXTURES.`}</p>}
      {error && <p role="alert" className="record-sheet__error">{error}</p>}
      <footer className="modal-actions">
        {confirmation ? <>
            <button type="button" className="ui-button ui-button--secondary" disabled={busy} onClick={() => stage('update')}>BACK</button>
            <button type="button" className="ui-button ui-button--danger" disabled={busy} onClick={() => submit(action)}>
              {action === 'delete' ? 'CONFIRM DELETE' : 'CONFIRM CANCELLATION'}
            </button>
          </> : <>
            <button type="button" className="ui-button ui-button--danger fixture-editor__delete" disabled={busy} onClick={() => stage('delete')}>DELETE FIXTURE</button>
            {editor.canCancel && <button type="button" className="ui-button ui-button--secondary" disabled={busy} onClick={() => stage('cancel')}>MARK AS CANCELLED</button>}
            {editor.canReinstate && <button type="button" className="ui-button ui-button--secondary" disabled={busy}
              onClick={() => submit('reinstate')}>REINSTATE</button>}
            {pending && !editor.canConfirm && <span>{item.supplierTrader} TO CONFIRM</span>}
            <button className="ui-button ui-button--primary" disabled={busy || scheduleInvalid || !fields.vessel.trim() || (publishing && publishingBlocked)}>
              {editor.canConfirm ? 'CONFIRM' : pending ? 'SAVE DRAFT' : 'SAVE'}
            </button>
          </>}
      </footer>
    </form>
  </Modal>;
}

export default function FixtureEditor({ item, onClose, onChanged }: {
  item: FixtureHistoryItem; onClose: () => void; onChanged: (action: EditorAction) => void;
}) {
  const { data: editor, error, retry } = useFixtureData(useCallback(async signal => {
    const value = await fixtureApi.editor(item.id, signal);
    if (value.item.deleted || item.deleted) throw new Error('FIXTURE CHANGED. REFRESH AND TRY AGAIN.');
    return value;
  }, [item.id, item.deleted]));
  if (editor) return <FixtureEditorForm editor={editor} onClose={onClose} onChanged={onChanged} />;
  return <Modal title="EDIT FIXTURE" onClose={onClose} wide><div className="fixture-dialog">
    {error ? <p role="alert">{error} <button type="button" className="ui-button ui-button--secondary" onClick={retry}>RETRY</button></p> : <p role="status">LOADING…</p>}
  </div></Modal>;
}
