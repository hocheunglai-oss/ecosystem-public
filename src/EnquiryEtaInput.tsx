import { useRef, useState } from 'react';
import { etaInputText } from './lib/fixtureSchedule';
import { retainEnquiryEtaYears, reviewEnquiryEta } from './lib/parser';

export function EnquiryEtaInput({ value, referenceDay, review = reviewEnquiryEta(value, referenceDay),
  disabled, invalid = !review.eta, describedBy, onChange }: {
  value: string; referenceDay: string; review?: ReturnType<typeof reviewEnquiryEta>;
  disabled?: boolean; invalid?: boolean; describedBy?: string; onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState<string>();
  const original = useRef('');
  return <input value={editing ?? (etaInputText(review, referenceDay) || value)} disabled={disabled}
    aria-invalid={invalid} aria-describedby={describedBy}
    onFocus={() => { original.current = review.eta; }}
    onChange={event => {
      const text = event.target.value;
      const eta = retainEnquiryEtaYears(text, original.current);
      const validated = reviewEnquiryEta(eta, referenceDay).eta;
      if (validated || !text.trim()) original.current = validated;
      setEditing(text);
      onChange(validated ? validated.toUpperCase() : eta);
    }}
    onBlur={() => setEditing(undefined)} />;
}
