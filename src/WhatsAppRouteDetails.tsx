import { createPortal } from 'react-dom';
import { useEffect, useState } from 'react';
import { useTestWorkspace } from './TestWorkspace';
import { assertSessionAvailable } from './lib/sessionGuard';

type Route = { centre: string; groupName: string; canConnect: boolean; connected: boolean; paused?: boolean; paired?: boolean };

export function WhatsAppRouteDetails({ target }: { target: HTMLDivElement | null }) {
  const { dataMode } = useTestWorkspace();
  const [routes, setRoutes] = useState<Route[]>([]);
  const [code, setCode] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [replace, setReplace] = useState(false);
  const route = routes.find(row => row.centre === 'singapore' && row.canConnect);
  const monitor = Boolean(target && dataMode === 'live' && route);
  useEffect(() => {
    if (busy) return;
    let pending: AbortController | undefined;
    async function refresh() {
      if (pending || document.hidden) return;
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch('/api/enquiries/dispatcher', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error();
        const value = await response.json();
        if (!Array.isArray(value.routes)) throw new Error();
        if (pending === controller) {
          setRoutes(value.routes);
          setUnavailable(false);
          if (value.routes.some((r: Route) => r.canConnect && r.connected)) {
            setCopyStatus('');
            setCode('');
          }
        }
      } catch {
        if (pending === controller) setUnavailable(true);
      } finally {
        clearTimeout(timeout);
        pending = undefined;
      }
    }
    void refresh();
    const timer = monitor ? setInterval(refresh, 5000) : undefined;
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      pending?.abort();
      pending = undefined;
    };
  }, [monitor, busy]);

  async function connect() {
    if (!target || busy || code || dataMode !== 'live') return;
    setBusy(true); setReplace(false); setError(''); setCopyStatus('');
    try {
      assertSessionAvailable();
      const response = await fetch('/api/enquiries/dispatcher', {
        method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', 'X-Eco-Request': '1', 'X-Eco-Data-Mode': 'live' },
        body: JSON.stringify({ action: 'connect' }),
      });
      const result = await response.json();
      if (!response.ok || !/^[A-Za-z0-9_-]{43}$/.test(result.token ?? '')) throw new Error('Could not connect the dispatcher.');
      setRoutes(rows => rows.map(row => row.centre === 'singapore' ? { ...row, connected: false, paused: false, paired: true } : row));
      setCode(result.token);
    } catch {
      setError('Could not connect the dispatcher.');
    } finally {
      setBusy(false);
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCode('');
      setCopyStatus('Code copied.');
    } catch {
      setError('Could not copy the code.');
    }
  }
  return <>
    {routes.map(route => <div key={route.centre}>
      <dt>{route.centre.toLowerCase() === 'singapore' ? 'SPC' : route.centre} WhatsApp group</dt>
      <dd className="personal-phone-value">
        <span data-preserve-case>{route.groupName}</span>
      </dd>
    </div>)}
    {target && monitor && route && createPortal(
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <span role="status">{unavailable ? 'Dispatcher status unavailable' : code ? 'Waiting for dispatcher' :
          route.paused ? 'Dispatcher paused' : route.connected ? 'SPC dispatcher online' : 'Dispatcher offline'}</span>
        {code ? <button type="button" className="ui-button" onClick={() => void copy()}>Copy connection code</button>
          : replace ? <>
            <span>Replacing the code disconnects the previous dispatcher.</span>
            <button type="button" className="ui-button" disabled={busy || unavailable} onClick={() => void connect()}>Replace code</button>
            <button type="button" className="ui-button" onClick={() => setReplace(false)}>Cancel</button>
          </> : <button type="button" className="ui-button" disabled={busy || unavailable}
            onClick={() => route.paired || route.connected || route.paused ? setReplace(true) : void connect()}>
            {route.paired || route.connected || route.paused ? 'Replace dispatcher' : 'Connect dispatcher'}
          </button>}
        {copyStatus && <span>{copyStatus}</span>}
      </div>, target)}
    {unavailable && !monitor && <div><dt>SPC WhatsApp group</dt><dd role="alert">WhatsApp groups are unavailable.</dd></div>}
    {error && <div><dt>SPC WhatsApp group</dt><dd role="alert">{error}</dd></div>}
  </>;
}
