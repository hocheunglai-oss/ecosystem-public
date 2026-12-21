import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { isSessionUnavailable } from './lib/sessionGuard';
import { vesselSnippet } from './lib/vesselSnippet';

// Only an opaque, single-use ticket leaves this editor. Navigation, logout, edits and
// starting another check for the same row all invalidate the prior destination.
export function useImoHandoff(
  revision: (id: string) => string | undefined,
  receive: (id: string, pair: ReturnType<typeof vesselSnippet>) => void,
) {
  const searches = useRef(new Map<string, { ticket: string; version: string; expires: number }>());
  useLayoutEffect(() => {
    const current = searches.current;
    for (const [id, check] of current) {
      if (check.version !== revision(id) || check.expires <= Date.now()) current.delete(id);
    }
    function accept(event: Event) {
      if (isSessionUnavailable() || !event.cancelable || event.defaultPrevented) return;
      const detail = (event as CustomEvent).detail;
      if (typeof detail !== 'string' || detail.length > 12500) return;
      let result;
      try { result = JSON.parse(detail); } catch { return; }
      if (typeof result?.text !== 'string') return;
      for (const [id, check] of current) {
        if (check.ticket !== result.ticket || check.expires <= Date.now() || check.version !== revision(id)) continue;
        current.delete(id);
        event.preventDefault();
        receive(id, vesselSnippet(result.text));
        break;
      }
    }
    document.addEventListener('eco-imo-result', accept);
    return () => document.removeEventListener('eco-imo-result', accept);
  });
  return (event: MouseEvent<HTMLAnchorElement>, id: string) => {
    const version = revision(id);
    if (!version || isSessionUnavailable() || event.defaultPrevented || event.button !== 0 || event.altKey || event.shiftKey) return;
    const ticket = crypto.randomUUID();
    const detail = JSON.stringify({ ticket, url: event.currentTarget.href });
    const nativeLink = document.dispatchEvent(new CustomEvent('eco-imo-open', { cancelable: true, detail }));
    if (nativeLink) return;
    event.preventDefault();
    searches.current.set(id, { ticket, version, expires: Date.now() + 15 * 60_000 });
  };
}
