(() => {
  const page = whatsappPage();
  const idleMs = 15000;
  let timer, busy = false, dispatching = false;
  let observed, unchangedSince, offered, lastActivity = -Infinity;

  function activity(event) {
    // Dispatcher generates pointer and input events, never keystrokes or paste.
    if (!event.isTrusted || (dispatching && ['pointerdown', 'input'].includes(event.type))) return;
    dispatching = false;
    lastActivity = performance.now();
    observed = offered = undefined;
  }
  for (const type of ['keydown', 'pointerdown', 'wheel', 'input', 'paste', 'compositionstart']) {
    window.addEventListener(type, activity, true);
  }

  function inspect() {
    const current = page.screen();
    const now = performance.now();
    if (!page.sameScreen(observed, current)) {
      observed = current;
      unchangedSince = now;
    }
    if (!current || now - lastActivity < idleMs) return;
    if ((current.menu || current.value.trim()) && now - unchangedSince < idleMs) return;
    return current;
  }

  async function poll() {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    let delay = 5000;
    try {
      if (navigator.onLine) {
        offered = inspect();
        // A pending receipt can be reported even when a screen blocks new work.
        const result = await chrome.runtime.sendMessage({ type: offered ? 'poll' : 'report-only' });
        // Accelerate only a confirmed send or a healthy, idle queue.
        if (result?.ok && result.sent) delay = 0;
        else if (result?.ok && result.idle) delay = 2000;
      }
    } catch {
      // The server lease determines whether an interrupted job can retry.
    } finally {
      offered = undefined;
      busy = dispatching = false;
      timer = setTimeout(poll, delay);
    }
  }
  window.addEventListener('online', poll);
  window.addEventListener('pageshow', event => { if (event.persisted) void poll(); });
  chrome.runtime.onMessage.addListener((input, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (input.type === 'check-poll') {
      void poll();
      respond({});
    } else if (input.type === 'check-active') {
      respond({ ready: busy && dispatching && navigator.onLine });
    } else if (input.type === 'prepare') {
      if (!busy || dispatching || !offered || !navigator.onLine) return respond({ ready: false });
      dispatching = true;
      const ready = page.prepareScreen(offered) && dispatching;
      observed = offered = undefined;
      respond({ ready });
    }
  });
  void poll();
})();
