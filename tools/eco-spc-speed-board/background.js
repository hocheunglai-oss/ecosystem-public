import { batch, canQuote, key, open, replyDraft, supportsBoard, uuid, validItem } from './model.js';

const panel = chrome.runtime.getURL('panel.html');
const waOrigin = 'https://web.whatsapp.com/';
const ecoOrigin = 'https://eco.fcuno.com/';
const running = new Set();
const sending = new Set();
// A native WhatsApp click would release the pointer in the middle of the trader's next drag.
const drags = new Map();
chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender;
  if (port.name !== 'board-drag' || sender?.url !== panel || !sender.tab?.id) return;
  const id = sender.tab.id;
  drags.set(id, port);
  port.onDisconnect.addListener(() => {
    if (drags.get(id) === port) drags.delete(id);
  });
});
let receiptWrite = Promise.resolve();
function holdSend(key, fingerprint, milliseconds) {
  const update = receiptWrite.then(async () => {
    const stored = (await chrome.storage.session.get(key))[key] || {};
    const now = Date.now();
    const live = Object.fromEntries(Object.entries(stored).filter(([, until]) => until > now));
    await chrome.storage.session.set({ [key]: { ...live, [fingerprint]: now + milliseconds } });
  });
  receiptWrite = update.catch(() => {});
  return update;
}
const tabMessage = (tabId, input) => chrome.tabs.sendMessage(tabId, input, { frameId: 0 });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message) => {
  throw new Error(message);
};

// Probe only the extension bridge. Only one tab reads ECO at a time.
// A frozen document must not leave the panel waiting indefinitely.
async function boardMessage(id, message, timeout) {
  let timer;
  try {
    const result = await Promise.race([
      tabMessage(id, message),
      new Promise(resolve => { timer = setTimeout(() => resolve({ status: 408 }), timeout); }),
    ]);
    return result ?? { status: 428 };
  } catch {
    return { status: 428 };
  } finally {
    clearTimeout(timer);
  }
}
async function ecoTabs() {
  const tabs = await chrome.tabs.query({ url: ecoOrigin + '*' });
  return tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
}
const awake = tab => tab.id && !tab.discarded && !tab.frozen;
const presence = tab => boardMessage(tab.id, { action: 'board-presence' }, 1000);

async function read(query = {}) {
  const tabs = await ecoTabs();
  if (!tabs.length) return { status: 404 };
  const candidates = tabs.filter(awake);
  if (!candidates.length) return { status: 423 };
  const probes = candidates.map(presence);
  let unavailable = 428;
  for (const [index, tab] of candidates.entries()) {
    const probe = await probes[index];
    if (probe.status === 200) {
      const reply = await boardMessage(tab.id, { action: 'board-read', query }, 9000);
      // Never route around an authentication or access decision. Drop a
      // bridge only if it disappeared or left live mode during the request.
      if (![409, 428].includes(reply.status)) return reply;
      unavailable = reply.status;
    } else if (probe.status !== 428) unavailable = probe.status;
  }
  return { status: unavailable };
}

async function currentRows(account, refs) {
  if (
    !uuid.test(account) ||
    !Array.isArray(refs) ||
    !refs.length ||
    refs.length > 250 ||
    refs.some((r) => !uuid.test(r?.id) || !key.test(r.key))
  )
    fail('SELECT THE ENQUIRY AGAIN');
  const found = new Map();
  for (let offset = 0; offset < refs.length; offset += 50) {
    const response = await read({
      ids: refs
        .slice(offset, offset + 50)
        .map((r) => r.id)
        .join(','),
    });
    if (
      response.status !== 200 ||
      response.data?.account !== account ||
      response.data.version !== 2 ||
      !supportsBoard(chrome.runtime.getManifest().version, response.data.minimumExtensionVersion) ||
      !Array.isArray(response.data.items) ||
      !response.data.items.every(validItem)
    )
      fail('CHECK YOUR LIVE ECO SESSION');
    for (const item of response.data.items) found.set(item.id, item);
  }
  return refs.map((ref) => {
    const item = found.get(ref.id);
    if (!item || item.key !== ref.key) fail('ENQUIRY CHANGED. SELECT AGAIN.');
    return item;
  });
}

async function active(id) {
  const tab = await chrome.tabs.get(id);
  const win = await chrome.windows.get(tab.windowId);
  if (!tab.active || !tab.url?.startsWith(waOrigin) || !win.focused) fail('RETURN TO THIS WHATSAPP TAB');
}

async function trade(tabId, input) {
  const id = tabId;
  if (running.has(id)) fail('FINISH THE CURRENT WHATSAPP ACTION');
  running.add(id);
  let native = false,
    ownSearch = '',
    deliveryLock;
  const page = (step, values = {}) => tabMessage(id, { action: 'board-chat', step, ...values });
  async function nativeInput() {
    await active(id);
    if (!native) {
      try {
        await chrome.debugger.attach({ tabId: id }, '1.3');
        native = true;
      } catch {
        fail('WHATSAPP INPUT IS BUSY. TRY AGAIN.');
      }
    }
    await active(id);
  }
  async function insert(text, check, values) {
    await nativeInput();
    if (!(await page(check, values)))
      fail(check === 'focus-search' ? 'CLEAR THE WHATSAPP SEARCH AND TRY AGAIN' : 'CHECK THE WHATSAPP DRAFT');
    await chrome.debugger.sendCommand({ tabId: id }, 'Input.insertText', { text });
  }
  async function click(check, values) {
    await nativeInput();
    const deadline = Date.now() + 10_000;
    let point;
    do {
      if (drags.has(id)) {
        while (drags.has(id) && Date.now() < deadline) await delay(50);
        if (drags.has(id)) fail('FINISH THE CURRENT WHATSAPP ACTION');
        if (check === 'send-point') await currentRows(input.account, input.refs);
      }
      await active(id);
      point = await page(check, values);
    } while (drags.has(id));
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
    const target = { tabId: id };
    const mouse = { x: point.x, y: point.y, button: 'left', clickCount: 1 };
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      ...mouse,
      type: 'mousePressed',
      buttons: 1,
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      ...mouse,
      type: 'mouseReleased',
      buttons: 0,
    });
    return true;
  }
  try {
    await active(id);
    if (input.kind === 'open') {
      const response = await read({ token: '00000000000000000000000000000000' });
      if (response.status !== 200 || response.data?.account !== input.account)
        fail('CHECK YOUR LIVE ECO SESSION');
    }
    const rows = input.kind === 'open' ? [] : await currentRows(input.account, input.refs);
    let name = input.name;
    if (input.kind === 'reply') {
      if (!canQuote(rows)) fail('BUYER TRADER GROUP UNAVAILABLE');
      const reply = await read({ reply: rows[0].id, revision: String(rows[0].revision) });
      if (reply.status !== 200 || reply.data?.account !== input.account || !reply.data.group)
        fail('BUYER TRADER GROUP UNAVAILABLE');
      name = reply.data.group;
    } else if (input.kind === 'send' && !name) {
      name = input.current;
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 256) fail('OPEN A WHATSAPP CHAT');
    const values = { name, expectedKind: input.kind === 'reply' ? 'group' : input.expectedKind };
    let match;
    if (input.current) {
      match = await page('locate', values);
      if (match !== 'open') fail('CURRENT CHAT CHANGED');
    } else {
      // A matching header or one visible shortcut cannot rule out another chat
      // with the same name outside WhatsApp's virtual list.
      await insert(name, 'focus-search', values);
      ownSearch = name;
      // Wait for WhatsApp search results, including duplicates and virtual rows.
      let previous = '',
        stable = 0;
      for (let i = 0; i < 50; i++) {
        await delay(140);
        const result = await page('search-result', values);
        stable = result === previous ? stable + 1 : 0;
        previous = result;
        if (stable >= 3 && result === 'one') break;
        if (stable >= 3 && result === 'many') fail('MORE THAN ONE CHAT HAS THIS NAME');
      }
      if (previous !== 'one' || stable < 3) fail('EXACT WHATSAPP CHAT UNAVAILABLE');
      match = await page('locate', { ...values, searched: true });
    }
    if (match === 'found') {
      if (!(await click('row-point', { ...values, searched: Boolean(ownSearch) })))
        fail('EXACT WHATSAPP CHAT UNAVAILABLE');
    } else if (match !== 'open') fail('EXACT WHATSAPP CHAT UNAVAILABLE');
    // Wait for a slow conversation mount without ever clicking a chat or Send twice.
    for (let i = 0; i < 50 && !(await page('is-open', values)); i++) await delay(120);
    if (!(await page('is-open', values))) fail('EXACT WHATSAPP CHAT UNAVAILABLE');
    if (ownSearch) {
      await page('clear-search', { name: ownSearch });
      ownSearch = '';
    }
    if (input.kind === 'open') {
      await active(id);
      if (!(await page('focus-composer', values))) fail('CHECK THE WHATSAPP CHAT');
      return { ok: true };
    }
    const reply = input.kind === 'reply';
    const ownerRows = await currentRows(input.account, input.refs);
    if (ownerRows.some((item) => !open(item))) fail('ENQUIRY IS CLOSED');
    if (reply) {
      const route = await read({ reply: rows[0].id, revision: String(rows[0].revision) });
      if (route.status !== 200 || route.data?.account !== input.account || route.data.group !== name)
        fail('BUYER TRADER GROUP CHANGED');
    }
    const prefsKey = 'eco-spc-speed-board:' + input.account;
    const prefs = (await chrome.storage.local.get(prefsKey))[prefsKey] || {};
    const message = reply
      ? replyDraft(ownerRows)
      : batch(ownerRows, prefs.ack || {}, prefs.useTemplate ? prefs.opening || '' : '');
    if (input.kind === 'send' && input.name && message !== input.message) fail('SELECT ENQUIRIES AGAIN');
    if (!message || message.length > 60000) fail('SELECT ENQUIRIES AGAIN');
    const memoKey = 'board-send:' + input.account;
    const fingerprint = [
      ...new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name + '\n' + message)),
      ),
    ].join('.');
    if (!reply) {
      const lock = input.account + ':' + fingerprint;
      if (sending.has(lock)) fail('ENQUIRY IS ALREADY BEING SENT');
      sending.add(lock);
      deliveryLock = lock;
    }
    const recent = (await chrome.storage.session.get(memoKey))[memoKey] || {};
    if (!reply && recent[fingerprint] > Date.now()) fail('CHECK WHATSAPP FOR THE PREVIOUS SEND');
    const draft = { ...values, message };
    if (await page('empty', values)) {
      if (reply) {
        await active(id);
        if (!(await page('paste-reply', draft))) fail('CHECK THE WHATSAPP DRAFT');
        // WhatsApp can render asynchronously. Only re-read, never paste twice.
        for (let i = 0; i < 12; i++) {
          if (await page('matches', draft)) return { ok: true };
          await delay(80);
        }
        fail('CHECK THE WHATSAPP DRAFT');
      }
      await insert(message, 'focus-empty', values);
      if (!(await page('matches', draft))) fail('CHECK THE WHATSAPP DRAFT');
    } else if (reply || !(await page('matches', draft))) {
      fail('FINISH THE EXISTING WHATSAPP DRAFT');
    }
    // The native Send control can appear after WhatsApp accepts the draft.
    let ready = false;
    for (let i = 0; i < 16; i++) {
      if (await page('send-point', draft)) {
        ready = true;
        break;
      }
      await delay(120);
    }
    if (!ready) fail('SEND BUTTON UNAVAILABLE. CHECK THE WHATSAPP DRAFT.');
    await currentRows(input.account, input.refs);
    await active(id);
    await holdSend(memoKey, fingerprint, 30_000);
    if (!(await click('send-point', draft))) fail('SEND BUTTON UNAVAILABLE. CHECK THE WHATSAPP DRAFT.');
    for (let i = 0; i < 20; i++) {
      if (await page('sent', { ...values, message })) {
        await holdSend(memoKey, fingerprint, 2_500);
        return { ok: true };
      }
      await delay(150);
    }
    fail('CHECK WHATSAPP FOR DELIVERY');
  } finally {
    if (ownSearch) await page('clear-search', { name: ownSearch }).catch(() => {});
    if (native) await chrome.debugger.detach({ tabId: id }).catch(() => {});
    if (deliveryLock) sending.delete(deliveryLock);
    running.delete(id);
  }
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id && tab.url?.startsWith(waOrigin))
    void tabMessage(tab.id, { action: 'toggle-board' }).catch(() => {});
});
// A visible board keeps the worker busy. Let Chrome install at idle without interrupting a send.
chrome.runtime.onUpdateAvailable.addListener(({ version }) => {
  void chrome.notifications.create('eco-board-pending-update', {
    type: 'basic', iconUrl: 'icon-128.png', title: 'ECO SPC SPEED BOARD ' + version,
    message: 'UPDATE READY. FINISH SENDING, THEN RESTART CHROME TO APPLY IT.',
  }).catch(() => {});
});
chrome.runtime.onMessage.addListener((input, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== panel ||
    !sender.tab?.url?.startsWith(waOrigin) ||
    !sender.tab.id
  )
    return;
  const id = sender.tab.id;
  async function handle() {
    if (input.action === 'feed') return read(input.query);
    if (input.action === 'visit-eco' || input.action === 'refresh-eco') {
      // Only this explicit user click can focus a tab. Re-query in case a
      // workspace was opened while the board was offline.
      const tabs = await ecoTabs();
      const existing = tabs[0];
      if (!existing?.id) await chrome.tabs.create({ url: ecoOrigin });
      else if (input.action === 'refresh-eco') {
        // Never interrupt a working tab if the bridge recovered since the last poll.
        const candidates = tabs.filter(awake);
        const probes = await Promise.all(candidates.map(presence));
        if (!candidates.length || probes.some(p => p.status !== 428)) return { ok: false };
        const tab = await chrome.tabs.get(candidates[0].id);
        if (tab.url !== candidates[0].url || !tab.url?.startsWith(ecoOrigin) || tab.pendingUrl ||
          tab.discarded || tab.frozen || tab.status !== 'complete') return { ok: false };
        await chrome.tabs.reload(tab.id);
      } else {
        await chrome.tabs.update(existing.id, { active: true });
        await chrome.windows.update(existing.windowId, { focused: true });
      }
      return { ok: true };
    }
    if (input.action === 'inspect')
      return tabMessage(id, {
        action: 'board-chat',
        step: input.names ? 'unread' : 'current',
        names: input.names,
      });
    if (input.action === 'trade' && ['send', 'reply', 'open'].includes(input.kind)) return trade(id, input);
    if (input.action === 'notify' && ['new', 'version'].includes(input.kind)) {
      // Desktop notifications contain no business records or chat names.
      const title = {
        new: 'NEW SPC ENQUIRY',
        version: 'SPEED BOARD UPDATE REQUIRED',
      }[input.kind];
      if (!/^[0-9a-z:-]{1,140}$/i.test(input.notificationId)) return;
      await chrome.notifications.create(input.notificationId, {
        type: 'basic',
        iconUrl: 'spc-sidebar-logo.png',
        title: 'ECO SPC SPEED BOARD',
        message: title,
      });
    }
  }
  handle()
    .then((value) => respond(value ?? null))
    .catch((error) => respond({ error: error.message || 'WHATSAPP UNAVAILABLE' }));
  return true;
});
