(() => {
  const worker = chrome.runtime.getURL('background.js');
  const live = () => document.documentElement.dataset.ecoDataMode === 'live';
  async function read(query) {
    if (!live()) return { status: 409 };
    const response = await fetch('/api/enquiries/records?' + new URLSearchParams({ board: '2', ...query }), {
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
      headers: { 'X-Eco-Data-Mode': 'live' },
    });
    if (!response.ok) return { status: response.status };
    const data = await response.json();
    return live() ? { status: 200, data } : { status: 409 };
  }
  chrome.runtime.onMessage.addListener((input, sender, respond) => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab ||
      (sender.url && sender.url !== worker) ||
      input?.action !== 'board-read'
    )
      return;
    read(input.query)
      .then(respond)
      .catch(() => respond({ status: 503 }));
    return true;
  });
})();
