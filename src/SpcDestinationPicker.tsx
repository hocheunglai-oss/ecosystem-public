import { useState } from 'react';
import type { SpcDestination, SpcGroups } from '../shared/commercialEnquiries';

// Bind the choice to the exact name the trader saw, even across list refreshes.
export function useSpcDestination(groups?: SpcGroups) {
  const [selection, setSelection] = useState<{ key: SpcDestination; name: string }>();
  const destination = selection && groups?.[selection.key] === selection.name ? selection.key : undefined;
  return {
    label: destination?.toUpperCase() ?? 'SPC',
    confirm: destination && { spcDestination: destination },
    required: !!groups && !destination,
    clear: () => setSelection(undefined),
    picker: (disabled: boolean) => groups && <small className="button-row spc-destination" role="group" aria-label="SPC WhatsApp group">
      {(['private', 'msc'] as const).map(key => <button key={key} type="button" disabled={disabled}
        aria-pressed={destination === key}
        className={destination === key ? 'button primary' : 'button secondary'}
        onClick={() => setSelection({ key, name: groups[key] })}>{key.toUpperCase()}</button>)}
      <span aria-live="polite" data-preserve-case>{destination ? groups[destination] : 'Choose a group'}</span>
    </small>,
  };
}
