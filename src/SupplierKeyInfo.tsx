import { bdnEnabled, type SupplierInfo } from '../shared/suppliers';
import { supplierGrades } from './lib/supplierPresentation';
import { supplierPicChoices } from './lib/supplierPicSelection';
import './supplier-key-info.css';

export const infoFields = [
  ['paymentTerms', 'Payment terms'], ['qualityClaimBar', 'Quality claim bar'],
  ['supplierTrader', 'Supplier trader'], ['availableGrade', 'Available grades'],
  ['foBdn', 'FO BDN'], ['goBdn', 'GO BDN'],
] as const;

interface Editor {
  saving: boolean;
  originalGrades: string;
  pic?: { options: string[]; disabled: boolean };
  change: (key: keyof SupplierInfo, value: string) => void;
}

function GradeButtons({ value, editor }: { value: string; editor: Editor }) {
  const grades = supplierGrades(value);
  const choices = [...new Set(['HSFO', 'VLSFO', 'LSMGO', ...supplierGrades(editor.originalGrades)])];
  function toggle(grade: string, selected: boolean) {
    const next = choices.filter(option => option === grade ? !selected : grades.includes(option));
    const original = supplierGrades(editor.originalGrades);
    return next.length === original.length && original.every(option => next.includes(option)) ? editor.originalGrades : next.join(', ');
  }
  return <div className="supplier-key-grades" role="group" aria-label="Available grades">
    {choices.map(grade => {
      const selected = grades.includes(grade);
      return <button type="button" className="button secondary" key={grade} disabled={editor.saving}
        data-grade={grade} aria-pressed={selected} onClick={() => editor.change('availableGrade',
          toggle(grade, selected))}>{grade}</button>;
    })}
  </div>;
}

function readValue(key: keyof SupplierInfo, value: string) {
  if (key === 'availableGrade') return <span className="supplier-key-grades">
    {supplierGrades(value).map(grade => <span key={grade} data-grade={grade}>{grade}</span>)}{!value.trim() && '—'}
  </span>;
  if (key === 'paymentTerms' || key === 'qualityClaimBar') return (value.trim() || '—').split(/(\d+(?:\.\d+)?)/)
    .map((part, index) => /^\d/.test(part) && Number(part) !== 30 ? <span className="supplier-key-exception" key={index}>{part}</span> : part);
  return value || '—';
}

export default function SupplierKeyInfo({ info, editor }: { info: SupplierInfo; editor?: Editor }) {
  const disabled = (key: keyof SupplierInfo) => (key === 'foBdn' || key === 'goBdn') && !bdnEnabled(info.availableGrade, key);
  return <dl className="supplier-key-info">{infoFields.map(([key, label]) => <div key={key}>
    <dt>{label}</dt>
    <dd>{!editor ? readValue(key, disabled(key) ? '' : info[key])
      : key === 'availableGrade' ? <GradeButtons value={info[key]} editor={editor} />
      : key === 'supplierTrader' && editor.pic ? <select aria-label={label} value={info[key]} disabled={editor.saving || editor.pic.disabled}
        onChange={event => editor.change(key, event.target.value)}>
        {supplierPicChoices(editor.pic.options, info[key]).map(option =>
          <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
      </select>
      : <input aria-label={label} value={disabled(key) ? '' : info[key]} maxLength={2000} disabled={editor.saving || disabled(key)} onChange={event => editor.change(key, event.target.value)} />}
    </dd>
  </div>)}</dl>;
}
