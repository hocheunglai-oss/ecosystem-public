const byId = id => document.getElementById(id);
const main = document.querySelector('main');
const scheme = matchMedia('(prefers-color-scheme: dark)');
const docked = window.parent !== window;
if (docked) document.documentElement.dataset.placement = 'dock';
const syncTheme = () => { document.documentElement.dataset.theme = scheme.matches ? 'dark' : 'light'; };
scheme.addEventListener('change', syncTheme);
syncTheme();
const selected = new Map();
const tradeStates = { open: '', stem: 'STEM', lost: 'LOST', postponed: 'POSTPONED', cancelled: 'CANCELLED' };
const deliveryStates = { failed_before_send: 'FAILED TO SEND', manual_review: 'DELIVERY NEEDS REVIEW' };
const events = { created: '', amend: 'AMENDED', reoffer: 'REOFFER' };
const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const storage = chrome.storage.local;
const storageReady = storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const preferenceKey = id => 'eco-spc-speed-board:' + id;
const uuid = /^[a-f0-9-]{36}$/i;
let account = '';
let items = [];
let preferences;
let refreshing;
let editingChat = '';
let dragging;

function button(text, action, label = text) {
  const control = document.createElement('button');
  control.className = 'ui-button';
  control.type = 'button';
  control.textContent = text;
  if (label !== text) control.setAttribute('aria-label', label);
  control.addEventListener('click', action);
  return control;
}

function state(message) {
  account = '';
  items = [];
  preferences = undefined;
  selected.clear();
  editingChat = '';
  main.hidden = true;
  byId('feed').replaceChildren();
  byId('supplier').replaceChildren();
  byId('buyer').replaceChildren();
  byId('opening').value = '';
  byId('connection').textContent = message;
  byId('connection').hidden = false;
}

function isFeed(value) {
  return uuid.test(value?.account ?? '') && Array.isArray(value?.items) && value.items.length <= 50 &&
    value.items.every(item => uuid.test(item?.id ?? '') && Number.isInteger(item.revision) && item.revision > 0 &&
      Object.hasOwn(tradeStates, item.status) && Object.hasOwn(events, item.event) && typeof item.buyerTrader === 'string' &&
      typeof item.text === 'string' && item.text.length <= 3000 && Number.isFinite(Date.parse(item.updatedAt)));
}

async function loadAccount(id) {
  await storageReady;
  const key = preferenceKey(id);
  const saved = (await storage.get(key))[key];
  preferences = {
    opening: typeof saved?.opening === 'string' ? saved.opening.slice(0, 600) : '',
    useTemplate: saved?.useTemplate === true,
    hidden: Array.isArray(saved?.hidden) ? saved.hidden.filter(value => uuid.test(value)).slice(0, 250) : [],
    chats: Array.isArray(saved?.chats) ? saved.chats.filter(chat => uuid.test(chat?.id ?? '') &&
      ['buyer', 'supplier'].includes(chat.group) && typeof chat.name === 'string' && typeof chat.label === 'string').slice(0, 100) : [],
  };
  account = id;
  byId('use-template').checked = preferences.useTemplate;
  byId('opening').value = preferences.opening;
  byId('show-hidden').setAttribute('aria-pressed', 'false');
  byId('copy-status').textContent = '';
  byId('chat-status').textContent = '';
  renderChats();
}

async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const tabs = await chrome.tabs.query({ url: 'https://eco.fcuno.com/*' });
      const [tab] = tabs.sort((first, second) => (second.lastAccessed ?? 0) - (first.lastAccessed ?? 0));
      if (!tab?.id) return state('OPEN ECO');
      // Chrome injects the bridge on navigation. A tab already open when the
      // extension was loaded or updated may have no receiver.
      const response = await chrome.tabs.sendMessage(tab.id, { action: 'feed' }).catch(() => null);
      if (!response) return state('REOPEN ECO TO CONNECT');
      if (response.status === 401) return state('SIGN IN TO ECO');
      if (response.status === 403) return state('SPC TRADER OR ADMIN ACCESS REQUIRED');
      if (response.status === 409) return state('OPEN THE LIVE ECO WORKSPACE');
      if (response.status !== 200) throw new Error('Feed unavailable');
      const feed = response.data;
      if (feed.version !== 1) return state('UPDATE REQUIRED');
      if (!isFeed(feed)) throw new Error('Invalid feed');
      const changedAccount = account !== feed.account;
      if (changedAccount) {
        state('LOADING ENQUIRIES');
        await loadAccount(feed.account);
      }
      const changed = changedAccount || JSON.stringify(items) !== JSON.stringify(feed.items);
      items = feed.items;
      for (const [id, revision] of selected) {
        if (!items.some(item => item.id === id && item.revision === revision && isOpen(item))) selected.delete(id);
      }
      byId('connection').hidden = true;
      main.hidden = false;
      if (changed) renderFeed();
    } catch {
      state('ENQUIRIES UNAVAILABLE');
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}

function savePreferences() {
  if (account) void storage.set({ [preferenceKey(account)]: preferences });
}

const isOpen = item => item.status === 'open' && Boolean(item.text);
const showHidden = () => byId('show-hidden').getAttribute('aria-pressed') === 'true';

function renderFeed() {
  if (!preferences) return;
  const hidden = new Set(preferences.hidden);
  const visible = items.filter(item => showHidden() || !hidden.has(item.id));
  const feed = byId('feed');
  const focused = document.activeElement?.dataset.item;
  const rows = visible.map(item => {
    const row = document.createElement('li');
    row.className = 'enquiry-card';
    row.dataset.selected = String(selected.has(item.id));
    const title = document.createElement('span');
    title.className = 'enquiry-text';
    title.textContent = item.text.replaceAll('*', '') || 'DELIVERY NEEDS REVIEW';
    const meta = document.createElement('span');
    meta.className = 'meta';
    const stamp = time.format(new Date(item.updatedAt)).toUpperCase();
    meta.textContent = [item.buyerTrader.toUpperCase(), stamp, tradeStates[item.status], events[item.event]].filter(Boolean).join(' · ');
    const children = [title, meta];
    if (Object.hasOwn(deliveryStates, item.delivery)) {
      const status = document.createElement('span');
      status.className = 'meta delivery-failure';
      status.textContent = deliveryStates[item.delivery];
      children.push(status);
    }
    let content = document.createElement('div');
    const actions = document.createElement('div');
    actions.className = 'enquiry-actions';
    if (isOpen(item) && !hidden.has(item.id)) {
      const select = button('', () => {
        if (selected.has(item.id)) selected.delete(item.id);
        else selected.set(item.id, item.revision);
        row.dataset.selected = String(selected.has(item.id));
        select.setAttribute('aria-pressed', String(selected.has(item.id)));
        selectionStatus();
      }, 'Select ' + title.textContent);
      select.dataset.item = item.id;
      select.setAttribute('aria-pressed', String(selected.has(item.id)));
      content = select;
    }
    content.className = 'enquiry-selection';
    content.append(...children);
    const hideControl = button(hidden.has(item.id) ? 'RESTORE' : '×', () => hide(item.id, !hidden.has(item.id)),
      hidden.has(item.id) ? 'RESTORE' : 'HIDE');
    if (!hidden.has(item.id)) {
      hideControl.classList.add('ui-button--icon');
      hideControl.title = 'HIDE';
    }
    actions.append(hideControl);
    row.append(content, actions);
    return row;
  });
  feed.replaceChildren(...rows);
  if (focused) rows.flatMap(row => [...row.querySelectorAll('button')]).find(control => control.dataset.item === focused)?.focus();
  byId('show-hidden').hidden = !items.some(item => hidden.has(item.id));
  if (byId('show-hidden').hidden) byId('show-hidden').setAttribute('aria-pressed', 'false');
  byId('hide-all').disabled = !visible.some(item => !hidden.has(item.id));
  selectionStatus();
}

function selectionStatus() {
  byId('copy').disabled = !selected.size;
  byId('copy').textContent = 'COPY SELECTED' + (selected.size ? ' (' + selected.size + ')' : '');
  for (const control of document.querySelectorAll('[data-copy-chat]')) control.disabled = !selected.size;
}

function hide(id, hidden) {
  if (!preferences) return;
  preferences.hidden = preferences.hidden.filter(value => value !== id);
  if (hidden) preferences.hidden.unshift(id);
  selected.delete(id);
  savePreferences();
  renderFeed();
}

async function copy(requested) {
  const owner = account;
  const output = byId('copy-status');
  output.textContent = '';
  if (!owner || !requested.length) return;
  await refresh();
  if (owner !== account || !preferences) return;
  const current = requested.map(old => items.find(item => item.id === old.id && item.revision === old.revision && isOpen(item)));
  if (current.some(item => !item)) {
    output.textContent = 'ENQUIRY CHANGED. SELECT AGAIN.';
    return;
  }
  const message = [preferences.useTemplate && preferences.opening.trim(),
    ...current.map(item => item.event === 'created' ? item.text : '*' + events[item.event] + '*\n' + item.text)]
    .filter(Boolean).join('\n\n');
  try {
    await navigator.clipboard.writeText(message);
    output.textContent = 'COPIED';
  } catch { output.textContent = 'COULD NOT COPY'; }
}

async function chatRequest(input) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true, url: 'https://web.whatsapp.com/*' });
  if (!tab?.id) return null;
  return chrome.tabs.sendMessage(tab.id, input).catch(() => null);
}

async function addChat(group) {
  const owner = account;
  const match = await chatRequest({ action: 'chat' });
  if (owner !== account || !preferences) return;
  const note = byId('chat-status');
  const name = match?.name;
  if (typeof name !== 'string' || !name || name.length > 250) { note.textContent = 'OPEN A WHATSAPP CHAT'; return; }
  if (preferences.chats.some(chat => chat.group === group && chat.name === name)) { note.textContent = 'CHAT ALREADY SAVED'; return; }
  if (preferences.chats.length >= 100) { note.textContent = 'CHAT SHORTCUT LIMIT REACHED'; return; }
  preferences.chats.push({ id: crypto.randomUUID(), group, name, label: name });
  savePreferences();
  note.textContent = '';
  renderChats();
}

async function openChat(chat) {
  const owner = account;
  const response = await chatRequest({ action: 'open-chat', name: chat.name });
  if (owner === account) byId('chat-status').textContent = response?.open ? '' : 'OPEN THE EXACT CHAT IN WHATSAPP';
  return owner === account && response?.open === true;
}

function moveChat(id, target, after) {
  const chats = preferences?.chats;
  if (!chats || id === target) return;
  const source = chats.find(chat => chat.id === id);
  const destination = chats.find(chat => chat.id === target);
  if (!source || !destination || source.group !== destination.group) return;
  const next = chats.filter(chat => chat.id !== id);
  next.splice(next.indexOf(destination) + Number(after), 0, source);
  preferences.chats = next;
  savePreferences();
  renderChats();
}

function clearDrop() {
  document.querySelectorAll('[data-drop]').forEach(row => row.removeAttribute('data-drop'));
}

function renderChats() {
  for (const group of ['supplier', 'buyer']) {
    const chats = preferences.chats.filter(chat => chat.group === group);
    const rows = chats.map((chat, index) => {
      const row = document.createElement('li');
      row.className = 'chat-row';
      if (editingChat === chat.id) {
        const input = document.createElement('input');
        input.type = 'text'; input.maxLength = 250; input.value = chat.label; input.setAttribute('aria-label', 'Chat name');
        row.append(input, button('SAVE', () => {
          if (!input.value.trim()) { input.focus(); return; }
          chat.label = input.value.trim(); editingChat = ''; savePreferences(); renderChats();
        }), button('CANCEL', () => { editingChat = ''; renderChats(); }));
        return row;
      }
      const up = button('↑', () => moveChat(chat.id, chats[index - 1].id, false), 'Move ' + chat.label + ' up');
      const down = button('↓', () => moveChat(chat.id, chats[index + 1].id, true), 'Move ' + chat.label + ' down');
      up.disabled = index === 0;
      down.disabled = index === chats.length - 1;
      const actions = document.createElement('details');
      actions.className = 'chat-actions';
      const handle = document.createElement('summary');
      handle.textContent = '⋯';
      handle.setAttribute('aria-label', 'Manage ' + chat.label);
      const copyToChat = button('OPEN & COPY', async () => {
        const requested = items.filter(item => selected.has(item.id));
        if (requested.length && await openChat(chat)) await copy(requested);
      });
      copyToChat.dataset.copyChat = '';
      copyToChat.disabled = !selected.size;
      actions.append(handle, button('RENAME', () => {
        editingChat = chat.id; renderChats(); byId(group).querySelector('input')?.focus();
      }), copyToChat, up, down, button('REMOVE', () => {
        preferences.chats = preferences.chats.filter(item => item.id !== chat.id);
        savePreferences();
        renderChats();
      }));
      row.append(button(chat.label, () => void openChat(chat)), actions);
      row.draggable = true;
      row.addEventListener('dragstart', event => {
        dragging = chat;
        event.dataTransfer.setData('text/plain', chat.id);
        event.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', () => { dragging = undefined; clearDrop(); });
      row.addEventListener('dragover', event => {
        if (!dragging || dragging.id === chat.id || dragging.group !== group) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        clearDrop();
        const rect = row.getBoundingClientRect();
        row.dataset.drop = event.clientY >= rect.top + rect.height / 2 ? 'after' : 'before';
      });
      row.addEventListener('dragleave', event => { if (!row.contains(event.relatedTarget)) row.removeAttribute('data-drop'); });
      row.addEventListener('drop', event => {
        const position = row.dataset.drop;
        if (!dragging || !position || event.dataTransfer.getData('text/plain') !== dragging.id) return;
        event.preventDefault();
        moveChat(dragging.id, chat.id, position === 'after');
        dragging = undefined;
        clearDrop();
      });
      return row;
    });
    byId(group).replaceChildren(...rows);
  }
}

byId('show-hidden').addEventListener('click', event => {
  event.currentTarget.setAttribute('aria-pressed', String(!showHidden()));
  renderFeed();
});
byId('hide-all').addEventListener('click', () => {
  preferences.hidden = [...new Set([...items.map(item => item.id), ...preferences.hidden])].slice(0, 250);
  selected.clear();
  savePreferences();
  renderFeed();
});
byId('copy').addEventListener('click', () => void copy(items.filter(item => selected.has(item.id))));
byId('use-template').addEventListener('change', event => { preferences.useTemplate = event.currentTarget.checked; savePreferences(); });
byId('opening').addEventListener('input', event => { preferences.opening = event.currentTarget.value; savePreferences(); });
document.querySelectorAll('[data-add]').forEach(control => control.addEventListener('click', () => void addChat(control.dataset.add)));
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
if (docked) {
  const close = byId('close-board');
  close.hidden = false;
  close.addEventListener('click', () => window.parent.postMessage('eco-spc-close', 'https://web.whatsapp.com'));
}
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (change.status === 'complete' && tab.url?.startsWith('https://eco.fcuno.com/')) void refresh();
});
chrome.tabs.onActivated.addListener(() => { if (!document.hidden) void refresh(); });
setInterval(() => { if (!document.hidden) void refresh(); }, 8000);
void refresh();
