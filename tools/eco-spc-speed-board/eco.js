(() => {
  const panel = chrome.runtime.getURL('panel.html');
  const isLive = () => document.documentElement.dataset.ecoDataMode === 'live';

  async function board() {
    if (!isLive()) return { status: 409 };
    const response = await fetch('/api/enquiries/records?board=1', {
      credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
      headers: { 'X-Eco-Data-Mode': 'live' },
    });
    if (!response.ok) return { status: response.status };
    if (!response.headers.get('content-type')?.includes('application/json')) return { status: 503 };
    const data = await response.json();
    return isLive() ? { status: response.status, data } : { status: 409 };
  }

  chrome.runtime.onMessage.addListener((input, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.url !== panel || input?.action !== 'feed') return;
    board().then(respond).catch(() => respond({ status: 503 }));
    return true;
  });
})();
