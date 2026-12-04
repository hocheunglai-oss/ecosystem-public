(() => {
  const panel = chrome.runtime.getURL('panel.html');
  const extensionOrigin = panel.slice(0, panel.lastIndexOf('/'));
  const isVisible = element => element.getClientRects().length > 0;
  let dock;

  function setBoard(open) {
    if (!open) {
      dock?.remove();
      dock = undefined;
      document.body.classList.remove('eco-spc-dock-open');
      return;
    }
    if (dock?.isConnected || !document.getElementById('pane-side')) return;
    dock = document.createElement('iframe');
    dock.id = 'eco-spc-dock';
    dock.title = 'ECO SPC Speed Board';
    dock.src = panel;
    dock.allow = 'clipboard-write';
    document.body.append(dock);
    document.body.classList.add('eco-spc-dock-open');
  }

  function openWhenReady() {
    if (!document.getElementById('pane-side')) return;
    ready.disconnect();
    setBoard(true);
  }
  const ready = new MutationObserver(openWhenReady);
  ready.observe(document.body, { childList: true, subtree: true });
  openWhenReady();

  window.addEventListener('message', event => {
    if (event.origin === extensionOrigin && dock?.contentWindow === event.source && event.data === 'eco-spc-close') setBoard(false);
  });

  function chatTitle() {
    const names = new Set(Array.from(document.querySelectorAll('#main header span[dir="auto"][title]'))
      .filter(isVisible).map(element => element.getAttribute('title').trim()).filter(Boolean));
    return names.size === 1 ? [...names][0] : '';
  }

  async function openChat(name) {
    if (chatTitle() === name) return true;
    const rows = new Set();
    for (const element of document.querySelectorAll('#pane-side span[dir="auto"][title]')) {
      if (element.getAttribute('title').trim() !== name || !isVisible(element)) continue;
      const row = element.closest('[role="row"], [role="listitem"]');
      if (row && isVisible(row)) rows.add(row);
    }
    if (rows.size !== 1) return false;
    const [row] = rows;
    (row.querySelector('[role="gridcell"]') ?? row).click();
    for (let attempt = 0; attempt < 8; attempt++) {
      if (chatTitle() === name) return true;
      await new Promise(resolve => setTimeout(resolve, 125));
    }
    return false;
  }

  chrome.runtime.onMessage.addListener((input, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (input?.action === 'toggle-board' && !sender.tab) {
      ready.disconnect();
      setBoard(!dock?.isConnected);
      return;
    }
    if (sender.url !== panel) return;
    if (input?.action === 'chat') {
      respond({ name: chatTitle() });
      return;
    }
    if (input?.action === 'open-chat' && typeof input.name === 'string' && input.name.length > 0 && input.name.length <= 250) {
      openChat(input.name).then(open => respond({ open })).catch(() => respond({ open: false }));
      return true;
    }
  });
})();
