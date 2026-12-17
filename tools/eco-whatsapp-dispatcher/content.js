(() => {
  const page = whatsappPage();

  async function poll() {
    let sent = false;
    try {
      if (page.ready()) {
        const result = await chrome.runtime.sendMessage({ type: 'poll' });
        sent = result?.ok === true && result.sent === true;
      }
    } catch {
      // Service worker restarts and transient disconnects must never submit a
      // second message. The lease in ECO determines whether a job can retry.
    }
    // Recheck readiness between jobs. An empty queue, a pause or any uncertainty backs off.
    setTimeout(poll, sent ? 0 : 5000);
  }
  void poll();
})();
