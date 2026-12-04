(() => {
  const panel = chrome.runtime.getURL('panel.html');
  const isVisible = element => element.getClientRects().length > 0;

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
    if (sender.id !== chrome.runtime.id || sender.url !== panel) return;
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
