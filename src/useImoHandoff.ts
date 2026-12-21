import { useLayoutEffect, useRef, type ClipboardEvent, type MouseEvent } from 'react';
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
  function pasteImo(event: ClipboardEvent<HTMLInputElement>, id: string) {
    const text = event.clipboardData.getData('text/plain');
    if (!/\d{7}/.test(text) || !/\bIMO\b|\(\d{7}\)/i.test(text)) return;
    event.preventDefault();
    if (isSessionUnavailable() || !revision(id)) return;
    searches.current.delete(id);
    receive(id, vesselSnippet(text));
  }
  function openImo(event: MouseEvent<HTMLAnchorElement>, id: string, sourceLink = false) {
    const version = revision(id);
    if (!version || isSessionUnavailable() || event.defaultPrevented || event.button !== 0 || event.altKey || event.shiftKey) return;
    searches.current.delete(id);
    if (!sourceLink) {
      const ticket = crypto.randomUUID();
      const detail = JSON.stringify({ ticket, url: event.currentTarget.href });
      if (!document.dispatchEvent(new CustomEvent('eco-imo-open', { cancelable: true, detail }))) {
        event.preventDefault();
        searches.current.set(id, { ticket, version, expires: Date.now() + 15 * 60_000 });
        return;
      }
    }
    // Leave the originating row ready for an explicit paste when the trader returns.
    const input = event.currentTarget.parentElement?.querySelector('input');
    input?.focus({ preventScroll: true });
    input?.select();
  }
  return { openImo, pasteImo };
}
