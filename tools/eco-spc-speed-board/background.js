chrome.action.onClicked.addListener(tab => {
  if (tab.id && tab.url?.startsWith('https://web.whatsapp.com/')) {
    void chrome.tabs.sendMessage(tab.id, { action: 'toggle-board' }).catch(() => {});
  }
});
