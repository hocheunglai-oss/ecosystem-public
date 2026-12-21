// Top-level ECO only. No clipboard, page scraping, account identity or enquiry access.
document.addEventListener('eco-imo-open', event => {
  if (event.defaultPrevented || !event.cancelable || !chrome.runtime?.id || !navigator.userActivation.isActive ||
      document.documentElement.dataset.ecoDataMode !== 'live') return;
  let request;
  try { request = JSON.parse(event.detail); } catch { return; }
  if (typeof request?.url !== 'string' || !request.url.startsWith('https://www.google.com/search?q=')) return;
  event.preventDefault();
  chrome.runtime.sendMessage({ action: 'open', ticket: request.ticket, url: request.url })
    .catch(() => false)
    .then(opened => { if (!opened) window.open(request.url, '_blank', 'noopener,noreferrer'); });
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.tab || message?.action !== 'return' ||
      document.documentElement.dataset.ecoDataMode !== 'live') return;
  const detail = JSON.stringify({ ticket: message.ticket, text: message.text });
  respond(!document.dispatchEvent(new CustomEvent('eco-imo-result', { cancelable: true, detail })));
});
