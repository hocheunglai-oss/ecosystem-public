(() => {
  const page = whatsappPage();
  let timer, busy = false;

  async function poll() {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    let sent = false;
    try {
      if (navigator.onLine && page.ready()) {
        const result = await chrome.runtime.sendMessage({ type: 'poll' });
        sent = result?.ok === true && result.sent === true;
      }
    } catch {
      // The server lease determines whether an interrupted job can retry.
    } finally {
      busy = false;
      timer = setTimeout(poll, sent ? 0 : 5000);
    }
  }
  window.addEventListener('online', poll);
  window.addEventListener('pageshow', event => { if (event.persisted) void poll(); });
  chrome.runtime.onMessage.addListener((input, sender, respond) => {
    if (sender.id === chrome.runtime.id && input.type === 'check-poll') {
      void poll();
      respond({});
    }
  });
  void poll();
})();
