const menu = 'send-to-ecosystem';
const prefix = 'check:';
const google = ['www.google.com', 'www.google.com.hk'];
const pending = chrome.storage.session;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: menu, title: 'SEND TO ECOSYSTEM', contexts: ['selection'],
    documentUrlPatterns: google.map(host => 'https://' + host + '/search*'),
  });
});

async function openSearch({ ticket, url }, sender) {
  const target = new URL(url);
  if (target.origin !== 'https://www.google.com' || target.pathname !== '/search' || target.username ||
      target.password || !target.searchParams.get('q') || target.href.length > 2500) return false;
  const tab = await chrome.tabs.create({
    windowId: sender.tab.windowId, active: true,
    url: 'https://www.google.com/search?q=' + encodeURIComponent(target.searchParams.get('q')),
  });
  // Session-only. Do not store the search term, selection, vessel or any ECO account details.
  await pending.set({ [prefix + tab.id]: { ticket, tab: sender.tab.id, documentId: sender.documentId, expires: Date.now() + 900000 } });
  return true;
}

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.origin !== 'https://eco.fcuno.com' || sender.frameId !== 0 ||
      !sender.tab?.id || !sender.documentId || request?.action !== 'open' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(request.ticket)) return;
  openSearch(request, sender).then(respond, () => respond(false));
  return true;
});

async function returnSelection(info, tab) {
  if (info.menuItemId !== menu || !info.selectionText || info.frameId > 0 || !tab?.id || !info.pageUrl) return;
  const page = new URL(info.pageUrl);
  if (page.protocol !== 'https:' || !google.includes(page.hostname) || page.pathname !== '/search') return;
  const key = prefix + tab.id;
  const check = (await pending.get(key))[key];
  if (!check) return;
  await pending.remove(key);
  if (check.expires <= Date.now()) return;
  const accepted = await chrome.tabs.sendMessage(check.tab, {
    action: 'return', ticket: check.ticket, text: info.selectionText.length <= 2000 ? info.selectionText : '',
  }, { documentId: check.documentId });
  if (accepted) await chrome.tabs.update(check.tab, { active: true });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  // The ECO tab may already have navigated or closed.
  void returnSelection(info, tab).catch(() => {});
});
chrome.tabs.onRemoved.addListener(id => { void pending.remove(prefix + id); });
