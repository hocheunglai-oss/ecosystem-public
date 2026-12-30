(() => {
  const page = whatsappPage();
  const idleMs = 15000;
  const navigationIdleMs = 5000;
  let timer, busy = false, dispatching = false;
  let editing = false, pressed = false;
  let obstructedSince, lastReport = -Infinity;
  let observed, unchangedSince, offered, lastActivity = -Infinity, lastEdit = -Infinity;

  function activity(event) {
    // Only our synchronous native edits generate trusted input. Even a pointer
    // press during a delivery belongs to the operator and cancels the offer.
    if (!event.isTrusted || (editing && event.type === 'input')) return;
    dispatching = false;
    lastActivity = performance.now();
    if (event.type !== 'pointerdown' && event.type !== 'wheel') lastEdit = lastActivity;
    observed = offered = undefined;
  }
  for (const type of ['keydown', 'pointerdown', 'wheel', 'input', 'paste', 'compositionstart']) {
    window.addEventListener(type, activity, true);
  }

  function edit(action) {
    editing = true;
    try { return action(); } finally { editing = false; }
  }

  function inspect() {
    const current = page.screen();
    const now = performance.now();
    if (current) {
      obstructedSince = undefined;
      lastReport = -Infinity;
    } else {
      obstructedSince ??= now;
    }
    if (!page.sameScreen(observed, current)) {
      observed = current;
      unchangedSince = now;
    }
    // A click or scroll alone need not exhaust ECO's 15-second readiness
    // window. Preserve the full quiet period for edits, searches and menus.
    if (!current || now - lastActivity < navigationIdleMs || now - lastEdit < idleMs) return;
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
        const reportOnly = !offered;
        // Allow initial loading and short transitions. Normal operator activity,
        // a known menu or a stale search are not an unexpected screen.
        const now = performance.now();
        const blocked = obstructedSince !== undefined && now >= idleMs && now - obstructedSince >= 4000 &&
          now - lastActivity >= navigationIdleMs && now - lastReport >= 60000;
        const result = await chrome.runtime.sendMessage({ type: reportOnly ? 'report-only' : 'poll', ...(blocked ? { blocked } : {}) });
        if (blocked && result?.reported) lastReport = now;
        // A blocked screen is rechecked locally without claiming any work.
        if (result?.ok && result.sent) delay = 0;
        else if (result?.ok && (result.idle || reportOnly)) delay = 2000;
      }
    } catch {
      // The server lease determines whether an interrupted job can retry.
    } finally {
      if (pressed) page.clearReceipt();
      pressed = false;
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
      pressed = false;
      dispatching = true;
      const ready = edit(() => page.prepareScreen(offered)) && dispatching;
      dispatching = ready;
      observed = offered = undefined;
      respond({ ready });
    } else if (input.type === 'delivery') {
      if (!busy || !dispatching || !navigator.onLine) return respond({ ready: false });
      const { step, args } = input;
      let result;
      switch (step) {
        case 'startSearch': case 'clearSearch': case 'stage': case 'clearOwnDraft':
          if (pressed) return respond({ ready: false });
          result = edit(() => page[step](...args));
          break;
        case 'openGroup': case 'groupOpen': case 'matchingDraft':
        case 'focusEmptyComposer': case 'acknowledged': case 'checkReceipt':
          result = page[step](...args);
          break;
        case 'submission':
          if (pressed) return respond({ ready: false });
          if (args.length === 3) pressed = true;
          result = page.submission(...args);
          break;
        default: return respond({ ready: false });
      }
      respond({ ready: dispatching, result });
    }
  });
  void poll();
})();
