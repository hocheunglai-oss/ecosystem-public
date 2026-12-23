import { createPortal } from 'react-dom';
import { useEffect, useState } from 'react';
import { useTestWorkspace } from './TestWorkspace';
import { assertSessionAvailable } from './lib/sessionGuard';

type Route = { centre: string; groupName: string; mscGroupName?: string; canConnect: boolean; connected: boolean };

export function WhatsAppRouteDetails({ target }: { target: HTMLDivElement | null }) {
  const { dataMode } = useTestWorkspace();
  const [routes, setRoutes] = useState<Route[]>([]);
  const [code, setCode] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/enquiries/dispatcher', { cache: 'no-store', signal: abort.signal }).then(async response => {
      if (!response.ok) throw new Error('WhatsApp groups are unavailable.');
      const value = await response.json();
      if (!abort.signal.aborted && Array.isArray(value.routes)) setRoutes(value.routes);
    }).catch(() => { if (!abort.signal.aborted) setError('WhatsApp groups are unavailable.'); });
    return () => abort.abort();
  }, []);

  async function connect() {
    if (!target || busy || code || dataMode !== 'live') return;
    setBusy(true); setError(''); setCopyStatus('');
    try {
      assertSessionAvailable();
      const response = await fetch('/api/enquiries/dispatcher', {
        method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(20_000),
        headers: { 'Content-Type': 'application/json', 'X-Eco-Request': '1', 'X-Eco-Data-Mode': 'live' },
        body: JSON.stringify({ action: 'connect' }),
      });
      const result = await response.json();
      if (!response.ok || !/^[A-Za-z0-9_-]{43}$/.test(result.token ?? '')) throw new Error('Could not connect the dispatcher.');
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
        {route.mscGroupName ? <span data-preserve-case>PRIVATE · {route.groupName}<br />MSC · {route.mscGroupName}</span>
          : <span data-preserve-case>{route.groupName}</span>}
      </dd>
    </div>)}
    {target && dataMode === 'live' && routes.some(route => route.centre === 'singapore' && route.canConnect) &&
      createPortal(copyStatus ? <span role="status">{copyStatus}</span>
        : code ? <button type="button" className="ui-button" onClick={() => void copy()}>Copy connection code</button>
        : routes.some(route => route.centre === 'singapore' && route.connected)
          ? <span>Dispatcher connected</span>
          : <button type="button" className="ui-button" disabled={busy} onClick={() => void connect()}>Connect dispatcher</button>, target)}
    {error && <div><dt>SPC WhatsApp group</dt><dd role="alert">{error}</dd></div>}
  </>;
}
