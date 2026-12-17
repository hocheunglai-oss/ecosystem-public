import { useSyncExternalStore } from 'react';
import { useAccess } from './auth';
import { officeTimeZone, timeZones } from './lib/localTime';

export type WaterBackground = 'diffuse' | 'watercolour';
export const BACKGROUND_STORAGE_KEY = 'ecosystem.background.v2';
const defaults = () => '';
const listeners = new Set<() => void>();
const temporary = new Map<string, string>();
const notify = () => listeners.forEach(listener => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  const storage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith('ecosystem.')) listener();
  };
  window.addEventListener('storage', storage);
  return () => { listeners.delete(listener); window.removeEventListener('storage', storage); };
}

function read(key: string | null) {
  if (!key) return defaults();
  const fallback = temporary.get(key);
  if (fallback !== undefined) return fallback;
  try { return localStorage.getItem(key) ?? ''; }
  catch { return defaults(); }
}

function usePreference(prefix: string) {
  const { realUser, preview, previewPerson } = useAccess();
  const key = realUser ? `${prefix}:${realUser.id}` : null;
  const value = useSyncExternalStore(subscribe, () => read(key), defaults);
  const editable = Boolean(key) && !preview && !previewPerson;
  function save(next: string) {
    if (!key || !editable) return;
    try {
      if (next) localStorage.setItem(key, next);
      else localStorage.removeItem(key);
      temporary.delete(key);
    } catch { temporary.set(key, next); }
    notify();
  }
  return { value, editable, save, realUser };
}

export function useWaterBackground() {
  const { value, editable, save } = usePreference(BACKGROUND_STORAGE_KEY);
  const background: WaterBackground = value === 'diffuse' ? 'diffuse' : 'watercolour';
  return { background, chooseBackground: save, canChooseBackground: editable };
}

export function useTimeZone() {
  const { value, editable, save, realUser } = usePreference('ecosystem.timezone.v1');
  const office = officeTimeZone(realUser?.officeName);
  const override = timeZones.includes(value) || value === 'UTC' || (value && Intl.supportedValuesOf?.('timeZone').includes(value)) ? value : '';
  return { office, override, timeZone: override || office, editable, chooseTimeZone: save };
}
