import { useEffect, useState } from 'react';
import { spcSpeedBoardInstallPath } from '../shared/access';
import { boardVersion, supportsBoard } from '../tools/eco-spc-speed-board/version.js';
import { useTestWorkspace } from './TestWorkspace';

type BoardRelease = { latest: string | null; storeId: string | null };

export default function SpeedBoardSetup() {
  const { dataMode, namespace } = useTestWorkspace();
  const [release, setRelease] = useState<BoardRelease | null>();
  const [copies, setCopies] = useState(new Map<string, string>());
  useEffect(() => {
    let check: AbortController | undefined;
    function detect() {
      const found = new Map<string, string>();
      const receive = (event: Event) => {
        try {
          const { id, version } = JSON.parse((event as CustomEvent).detail);
          if (typeof id === 'string' && /^[a-p]{32}$/.test(id) && boardVersion(version)) found.set(id, version);
        } catch { /* Ignore unrelated page events. This signal never grants access. */ }
      };
      document.addEventListener('eco-speed-board-version', receive);
      document.dispatchEvent(new Event('eco-speed-board-check'));
      document.removeEventListener('eco-speed-board-version', receive);
      setCopies(found);
    }
    async function refresh() {
      detect();
      check?.abort();
      check = new AbortController();
      const { signal } = check;
      const result = await fetch(spcSpeedBoardInstallPath + '?status=1', {
        cache: 'no-store', redirect: 'error', headers: { 'X-Eco-Data-Mode': dataMode },
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      }).then(r => r.ok ? r.json() as Promise<BoardRelease> : null).catch(() => null);
      if (!signal.aborted) setRelease(result);
    }
    void refresh();
    const retry = window.setTimeout(detect, 900);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(retry);
      window.removeEventListener('focus', refresh);
      check?.abort();
    };
  }, [dataMode, namespace]);
  const installed = [...copies.values()][0];
  const store = release?.storeId;
  const outdated = installed && release?.latest && !supportsBoard(installed, release.latest);
  const manual = store && installed && !copies.has(store);
  const warning = copies.size > 1 ? 'Multiple copies detected. Keep one enabled after transferring shortcuts.'
    : manual ? 'Manual copy. Back up shortcuts and template before switching to the Store.'
    : outdated ? (store ? 'Update available. Chrome updates automatically when idle. Restart after sending if needed.' : 'Update available. Replace the files in the same folder and reload the extension.')
    : null;
  return <div className="personal-board" role="group" aria-label="Speed Board for Chrome">
    <strong>Speed Board for Chrome</strong>
    <div role="status">
      <span>Installed · {[...copies.values()].join(' / ') || 'Not detected'}</span>
      <span>Latest · {release === undefined ? 'Checking…' : release?.latest || 'Unavailable'}</span>
      {warning ? <strong className="personal-board-warning">{warning}</strong>
        : !installed ? <span>Already installed? Refresh ECO. Older copies may not report a version.</span>
        : store ? <span>Chrome manages updates.</span> : null}
    </div>
    <a className="ui-button" href={spcSpeedBoardInstallPath} target="_blank" rel="noopener noreferrer">
      {store ? copies.has(store) ? 'View in Chrome Web Store' : 'Install Speed Board'
        : release ? 'Download Speed Board ZIP' : 'Speed Board for Chrome'}
    </a>
  </div>;
}
