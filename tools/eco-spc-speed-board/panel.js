import { amendment } from './enquiry.js';
import {
  batch,
  batchTitle,
  canQuote,
  feedGroups,
  defaultOpening,
  duplicates,
  key,
  open,
  pending,
  supportsBoard,
  uuid,
  validItem,
  verifiedQuote,
} from './model.js';

const $ = (id) => document.getElementById(id);
const main = document.querySelector('main');
const call = (input) => chrome.runtime.sendMessage(input);
const accountKey = (account) => 'eco-spc-speed-board:' + account;
const storage = chrome.storage.local;
const ready = storage.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Hong_Kong',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const selected = new Map();
const expanded = new Set();
const removed = new Set();
const queue = [];
const removalPrefix = (owner) => 'eco-spc-removed:' + owner + ':';
let account = '',
  token = '',
  items = [],
  prefs,
  active = true,
  loading,
  busy = false,
  dragging,
  editing = '',
  menuTimer,
  errorTimer,
  write = Promise.resolve();
const refs = (rows) => rows.map(({ id, key }) => ({ id, key }));
const find = (id) => items.find((item) => item.id === id);
const isPending = (item) => pending(item, prefs.ack);
const chosen = () => items.filter((i) => selected.has(i.id));
function element(tag, cls, value) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (value) el.textContent = value;
  return el;
}
function button(label, fn, cls, name) {
  const b = element('button', cls, label);
  b.type = 'button';
  if (name) {
    b.setAttribute('aria-label', name);
    b.title = name;
  }
  b.onclick = fn;
  return b;
}
function actionError(message = '') {
  clearTimeout(errorTimer);
  $('action-error').textContent = message;
  if (message) errorTimer = setTimeout(() => actionError(), 6500);
}
function reset(message) {
  account = '';
  token = '';
  items = [];
  prefs = undefined;
  editing = '';
  dragging?.port?.disconnect();
  dragging = undefined;
  queue.length = 0;
  selected.clear();
  expanded.clear();
  main.hidden = true;
  removed.clear();
  actionError();
  for (const id of ['feed', 'buyer', 'supplier']) $(id).replaceChildren();
  $('opening').value = '';
  toggleOpening(false);
  $('connection').replaceChildren(message);
  $('connection').hidden = false;
  if (message === statusMessage[403] || !Object.values(statusMessage).includes(message)) return;
  const label = message === statusMessage[404] ? 'OPEN ECO' : 'GO TO ECO';
  $('connection').append(button(label, async () => {
    const result = await call({ action: 'visit-eco' }).catch(() => null);
    if (!result?.ok) void refresh();
  }));
}
function save() {
  if (!prefs || !account) return;
  const snapshot = structuredClone(prefs),
    owner = accountKey(account);
  write = write.catch(() => {}).then(() => storage.set({ [owner]: snapshot }));
  return write;
}
async function loadAccount(id) {
  await ready;
  await write;
  const saved = (await storage.get(accountKey(id)))[accountKey(id)] || {};
  prefs = {
    chats: Array.isArray(saved.chats)
      ? saved.chats
          .filter(
            (c) =>
              uuid.test(c?.id) &&
              ['buyer', 'supplier'].includes(c.group) &&
              typeof c.name === 'string' &&
              typeof c.label === 'string',
          )
          .slice(0, 100)
      : [],
    seen: Array.isArray(saved.seen) ? saved.seen.filter((id) => uuid.test(id)) : [],
    ack: saved.ack || {},
    start: saved.start || Date.now(),
    opening:
      typeof saved.opening === 'string' && (saved.opening || saved.start) ? saved.opening : defaultOpening,
    useTemplate: saved.useTemplate !== false,
  };
  account = id;
  // Keep dismissals made before the board switched to one storage key per enquiry.
  if (Array.isArray(saved.hidden) && saved.hidden.length) {
    await storeRemovals(
      id,
      saved.hidden.filter((key) => uuid.test(key)),
    );
  }
  if (!saved.start || Array.isArray(saved.hidden)) await save();
  $('use-template').checked = prefs.useTemplate;
  $('opening').value = prefs.opening;
  renderChats();
}
const statusMessage = {
  401: 'SIGN IN TO ECO',
  403: 'SPC TRADER OR ADMIN ACCESS REQUIRED',
  404: 'OPEN THE LIVE ECO WORKSPACE',
  409: 'OPEN THE LIVE ECO WORKSPACE',
  423: 'WAKE THE EXISTING ECO TAB',
  428: 'REFRESH THE EXISTING ECO TAB',
};
async function feed(query = {}) {
  const response = await call({ action: 'feed', query });
  if (response?.status !== 200) throw Error(statusMessage[response?.status] || 'ENQUIRIES UNAVAILABLE');
  const data = response.data;
  if (
    data?.version !== 2 ||
    !supportsBoard(chrome.runtime.getManifest().version, data.minimumExtensionVersion)
  ) {
    const error = Error('SPEED BOARD UPDATE REQUIRED');
    error.required = /^\d+(?:\.\d+){1,3}$/.test(data?.minimumExtensionVersion)
      ? data.minimumExtensionVersion
      : String(data?.version ?? 'unknown');
    throw error;
  }
  if (!uuid.test(data.account) || !key.test(data.token)) throw Error('ENQUIRIES UNAVAILABLE');
  return data;
}
async function snapshot(oldToken, retry = true) {
  const initial = { token: '0'.repeat(32), all: '1' };
  let data = await feed(oldToken ? { token: oldToken, all: '1' } : initial);
  if (account && data.account !== account) {
    reset('CONNECTING TO ECO');
    data = await feed(initial);
  }
  if (data.token === oldToken && data.account === account) {
    return;
  }
  let next = data.items;
  if (!next && Array.isArray(data.index)) {
    const ids = new Set();
    for (const pair of data.index) {
      if (!Array.isArray(pair) || pair.length !== 2 || !uuid.test(pair[0]) || !key.test(pair[1]) || ids.has(pair[0]))
        throw Error('ENQUIRIES UNAVAILABLE');
      ids.add(pair[0]);
    }
    const cached = new Map(account === data.account ? items.map((i) => [i.id, i]) : []);
    const missing = data.index.filter(([id, k]) => cached.get(id)?.key !== k);
    for (let i = 0; i < missing.length; i += 50) {
      const changed = await feed({
        ids: missing
          .slice(i, i + 50)
          .map(([id]) => id)
          .join(','),
      });
      if (changed.account !== data.account || changed.token !== data.token) {
        if (changed.account !== data.account) reset('CONNECTING TO ECO');
        // Never publish a partial snapshot. After one retry defer to the next poll.
        if (retry) return snapshot('', false);
        throw Error('SYNCING CHANGES');
      }
      changed.items.forEach((row) => cached.set(row.id, row));
    }
    next = data.index.map(([id, k]) => (cached.get(id)?.key === k ? cached.get(id) : null));
  }
  if (!Array.isArray(next) || !next.every(validItem))
    throw Error('ENQUIRIES UNAVAILABLE');
  const same = account === data.account;
  if (!same) {
    reset('CONNECTING TO ECO');
    await loadAccount(data.account);
  }
  const prefix = removalPrefix(account);
  const present = new Set(next.map(item => item.id));
  prefs.seen = prefs.seen.filter(id => present.has(id));
  const dismissed = await storage.get(next.map((item) => prefix + item.id));
  for (const item of next) if (dismissed[prefix + item.id]) removed.add(item.id);
  if (same) {
    const previous = new Set(items.map((item) => item.id));
    const notified = new Set();
    for (const item of next)
      if (open(item) && !previous.has(item.id) && !removed.has(item.id) && Date.parse(item.createdAt) > prefs.start) {
        if (item.batchId && notified.has(item.batchId)) continue;
        if (item.batchId) notified.add(item.batchId);
        if (!dragging) $('feed').scrollTop = 0;
        void notify('new', item);
      }
  }
  items = next.sort((a, b) => {
    const ongoing = Number(b.status === 'open') - Number(a.status === 'open');
    return ongoing || Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
  token = data.token;
  for (const [id, k] of selected) if (find(id)?.key !== k || removed.has(id) || !open(find(id))) selected.delete(id);
  renderFeed();
}
function connectionWarning(level) {
  if ($('connection').dataset.warning === level) return;
  $('connection').dataset.warning = level;
  window.parent.postMessage({ type: 'eco-spc-warning', level }, 'https://web.whatsapp.com');
}
let lastSync, generation = 0, failures = 0, nextCheck = 0;
function status(level, label) {
  $('sync').dataset.state = level;
  if ($('state').textContent !== label) $('state').textContent = label;
  $('checked').textContent = lastSync
    ? 'SYNC ' + lastSync.toLocaleTimeString('en-GB', {hour12:false})
    : 'CHECK NOW';
}
function cover(message) {
  main.hidden = true;
  queue.splice(1);
  $('connection').textContent = message;
  $('connection').hidden = false;
}
function refresh() {
  if (loading) return loading;
  const attempt = generation;
  if (!navigator.onLine) {
    cover('OFFLINE · WAITING FOR NETWORK');
    status('offline', 'OFFLINE');
    connectionWarning('offline');
    return;
  }
  if (main.hidden) status('checking', failures ? 'RETRYING' : 'CONNECTING');
  const slow = setTimeout(() => {
    if (attempt !== generation || main.hidden) return;
    status('checking', 'SYNC DELAY');
    cover('WAITING FOR ECO');
    connectionWarning('offline');
  }, 6000);
  loading = snapshot(token)
    .then(() => {
      if (attempt !== generation) return;
      lastSync = new Date();
      failures = nextCheck = 0;
      status('online', 'ECO ONLINE');
      connectionWarning('');
      main.hidden = !active || document.hidden;
      $('connection').hidden = !main.hidden;
    })
    .catch((e) => {
      if (attempt !== generation) return;
      if (e.required || Object.values(statusMessage).includes(e.message)) {
        lastSync = undefined;
        reset(e.message);
        status('offline', e.required ? 'UPDATE' : 'CHECK ECO');
        connectionWarning(e.required ? 'update' : '');
        if (e.required) void notify('version', null, e.required);
      } else {
        // Hide stale data and cancel queued actions. Keep the local editor and
        // selections until a complete, same-account snapshot can be verified.
        cover('RECONNECTING TO ECO');
        status('offline', 'RETRYING');
        connectionWarning('offline');
      }
      failures++;
      nextCheck = Date.now() + Math.min(15000, 1000 * 2 ** Math.min(failures - 1, 4));
    })
    .finally(() => {
      clearTimeout(slow);
      loading = undefined;
      if (attempt !== generation && active && !document.hidden) void refresh();
    });
  return loading;
}
function recheck() {
  generation++;
  nextCheck = 0;
  cover('CHECKING ECO');
  status('checking', 'CHECKING');
  if (active && !document.hidden) void refresh();
}
$('sync').onclick = () => { if (!loading) void refresh(); };
window.addEventListener('online', recheck);
window.addEventListener('offline', recheck);
window.addEventListener('pageshow', e => { if (e.persisted) recheck(); });
async function notify(kind, item, required) {
  const id =
    kind === 'version' ? 'version:' + required.replaceAll('.', '-') : [kind, account, item.id, ''].join(':');
  const memo = 'notified:' + id;
  const area = kind === 'version' ? storage : chrome.storage.session;
  if ((await area.get(memo))[memo]) return;
  await area.set({ [memo]: true });
  await call({ action: 'notify', kind, notificationId: id });
}
function remember(item) {
  prefs.seen = [item.id, ...prefs.seen.filter((id) => id !== item.id)];
}
function storeRemovals(owner, ids) {
  const prefix = removalPrefix(owner);
  return storage.set(Object.fromEntries(ids.map((id) => [prefix + id, true])));
}
function removeRows(rows) {
  const owner = account;
  void storeRemovals(
    owner,
    rows.map((item) => item.id),
  ).catch(() => {
    if (account === owner) actionError('COULD NOT REMOVE ENQUIRY FROM BOARD');
  });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !account) return;
  const prefix = removalPrefix(account);
  let changed = false;
  for (const [key, entry] of Object.entries(changes)) {
    if (!key.startsWith(prefix) || entry.newValue !== true) continue;
    const id = key.slice(prefix.length);
    removed.add(id);
    selected.delete(id);
    changed = true;
  }
  if (changed) renderFeed();
});
function select(item) {
  if (selected.has(item.id)) selected.delete(item.id);
  else {
    if (isPending(item) || chosen().some(isPending)) selected.clear();
    selected.set(item.id, item.key);
  }
  remember(item);
  save();
  renderFeed(item.id);
}
function setSendLabel() {
  const rows = chosen(),
    count = rows.length;
  const temp = count && prefs?.useTemplate && prefs.opening.trim() && !rows.some(isPending) ? ' TEMP &' : '';
  $('send').textContent = count ? 'SEND' + temp + ' ' + count + (count === 1 ? ' ENQ' : ' ENQS') : 'SEND';
  $('send').disabled = !count || busy;
}
function showQueue() {
  for (const row of document.querySelectorAll('.chat[data-chat]')) {
    row.setAttribute('aria-busy', String(queue.some(job => job.chat?.id === row.dataset.chat)));
  }
}

// Only a saved destination can wait. An active-chat send or a reply depends on the current view.
async function act(kind, rows, chat) {
  if (!account || (kind !== 'open' && !rows.length)) return;
  const namedSend = kind === 'send' && chat;
  if (busy && !namedSend) return actionError('FINISH THE CURRENT WHATSAPP ACTION');
  const message = namedSend ? batch(rows, prefs.ack, prefs.useTemplate ? prefs.opening : '') : undefined;
  if (namedSend && queue.some(job => job.chat?.name === chat.name && job.message === message)) return;
  queue.push({ owner: account, kind, rows, chat: chat && { ...chat }, message });
  showQueue();
  if (busy) return;
  busy = true;
  setSendLabel();
  actionError();
  try {
    while (queue.length) {
      const job = queue[0];
      try {
        await perform(job);
      } catch (error) {
        if (job.owner === account) actionError(job.chat ? job.chat.label + ' · ' + error.message : error.message);
      }
      if (queue[0] === job) queue.shift();
      showQueue();
    }
  } finally {
    busy = false;
    setSendLabel();
  }
}

async function perform({ owner, kind, rows, chat, message }) {
  let current;
  if (kind === 'send' && !chat) {
    current = (await call({ action: 'inspect' }))?.name;
    if (!current) throw Error('OPEN A WHATSAPP CHAT');
  }
  await write;
  if (owner !== account || !active || document.hidden || main.hidden) return;
  if (chat && !prefs.chats.some(c => c.id === chat.id && c.name === chat.name && c.kind === chat.kind))
    throw Error('CHECK THE WHATSAPP CHAT');
  if (rows.some(row => removed.has(row.id) || find(row.id)?.key !== row.key))
    throw Error('ENQUIRY CHANGED. SELECT AGAIN.');
  const result = await call({
    action: 'trade',
    kind,
    name: chat?.name,
    current,
    expectedKind: chat?.kind,
    account: owner,
    refs: refs(rows),
    message,
  });
  if (owner !== account) return;
  if (!result?.ok) throw Error(result?.error || 'WHATSAPP UNAVAILABLE');
  for (const item of rows) {
    if (find(item.id)?.key !== item.key) continue;
    remember(item);
    if (kind === 'send') selected.delete(item.id);
  }
  if (rows.length) save();
  renderFeed();
}
function replyButton(members) {
  const item = members[0];
  // The header quotes the selected subset of this batch. An individual arrow
  // on a selected row quotes the selection, even across separate emails.
  const subset = members.filter(row => selected.has(row.id));
  const rows = !subset.length ? members : members.length > 1 ? subset : chosen();
  const reply = button('', () => act('reply', rows), 'arrow', 'Reply to ' + item.buyerTrader +
    (rows.length > 1 ? ' · ' + rows.length + ' enquiries' : ''));
  reply.disabled = !canQuote(rows);
  if (reply.disabled) reply.title = 'BUYER TRADER GROUP UNAVAILABLE';
  return reply;
}

function startEnquiryDrag(event, li, grab) {
  beginDrag({ refs: refs(grab) });
  event.dataTransfer.effectAllowed = 'copy';
  event.dataTransfer.setData('application/x-eco-board', 'enquiries');
  for (const row of $('feed').children) {
    if (grab.some(i => i.id === row.dataset.id || (i.batchId && i.batchId === row.dataset.batch))) row.dataset.dragging = '';
  }
  event.dataTransfer.setDragImage(li, Math.min(40, li.offsetWidth), 12);
}

function batchHeader(members) {
  const id = members[0].batchId;
  const shown = expanded.has(id);
  const count = members.filter(item => selected.has(item.id)).length;
  const amendments = members.filter(isPending);
  const blocked = !!amendments.length || !members.every(open);
  const header = element('li', 'record batch-row');
  header.dataset.batch = id;
  header.dataset.closed = 'false';
  header.dataset.new = String(members.some(item => !prefs.seen.includes(item.id)));
  header.dataset.amended = String(!!amendments.length);
  header.dataset.selected = String(count === members.length);
  const toggle = button('', () => {
    if (shown) expanded.delete(id);
    else expanded.add(id);
    renderFeed();
    $('feed').querySelector('[data-batch="' + id + '"] .batch-toggle')?.focus({ preventScroll: true });
  }, 'batch-toggle', shown ? 'Collapse batch' : 'Expand batch');
  toggle.setAttribute('aria-expanded', String(shown));
  const title = batchTitle(members);
  const pick = button('', () => {
    if (chosen().some(isPending)) selected.clear();
    for (const item of members) {
      if (count === members.length) selected.delete(item.id);
      else selected.set(item.id, item.key);
      remember(item);
    }
    save();
    renderFeed();
    $('feed').querySelector('[data-batch="' + id + '"] .pick')?.focus({ preventScroll: true });
  }, 'pick', 'Select batch ' + title);
  pick.disabled = blocked;
  pick.setAttribute('aria-pressed', count === 0 ? 'false' : count === members.length ? 'true' : 'mixed');
  pick.append(element('strong', 'vessel', title));
  const meta = element('div', 'meta');
  if (blocked) meta.append(element('b', 'changed', amendments.length ? 'AMENDED' : 'INCOMPLETE'));
  if (count) meta.append(element('b', '', count + ' SELECTED'));
  meta.append(element('b', 'trader', members[0].buyerTrader.toUpperCase()), '· ' + clock.format(Date.parse(members[0].createdAt)).toUpperCase());
  const body = element('div', 'record-body');
  body.append(pick, meta);
  const remove = button('×', () => removeRows(members), 'remove', 'Remove batch from board');
  header.append(replyButton(members), body, toggle, remove);
  header.onclick = event => {
    if (!event.target.closest('button')) pick.click();
  };
  header.draggable = !blocked;
  header.ondragstart = event => {
    const extra = chosen().filter(item => item.batchId !== id);
    if (blocked || extra.some(isPending)) {
      actionError('SEND AMENDMENTS INDIVIDUALLY');
      return event.preventDefault();
    }
    startEnquiryDrag(event, header, [...members, ...extra]);
  };
  header.ondragend = endDrag;
  return header;
}

function renderFeed(focusId) {
  if (!prefs || dragging) return;
  const visibleItems = items.filter((item) => !removed.has(item.id));
  const warnings = duplicates(visibleItems);
  const ul = $('feed'),
    scroll = ul.scrollTop;
  function recordRow(item) {
    const li = element('li', 'record');
    li.dataset.id = item.id;
    const amend = isPending(item) && open(item);
    li.dataset.amended = String(amend);
    li.dataset.selected = String(selected.has(item.id));
    li.dataset.closed = String(item.status !== 'open');
    li.dataset.new = String(open(item) && !amend && !prefs.seen.includes(item.id));
    const body = element('div', 'record-body');
    const pick = button('', () => select(item), 'pick', 'Select ' + item.text.replaceAll('*', ''));
    pick.setAttribute('aria-pressed', String(selected.has(item.id)));
    pick.disabled = !open(item);
    const change = amend ? amendment(item) : null;
    if (change) {
      pick.append(element('strong', 'change-heading', change.heading));
      pick.setAttribute('aria-label', change.heading + ' ' + pick.getAttribute('aria-label'));
    }
    const segments = change?.marked ?? (item.text || item.vessel || 'ENQUIRY INCOMPLETE').split(/\s+\/\s+/);
    segments.forEach((part, index) => {
      if (index) pick.append(' / ');
      const el = element('span', index === 0 ? 'vessel' : '');
      for (const [n, t] of part.split('*').entries())
        el.append(n % 2 ? element('strong', amend ? 'changed' : '', t) : document.createTextNode(t));
      pick.append(el);
    });
    const meta = element('div', 'meta');
    if (warnings.has(item.id)) meta.append(element('b', 'duplicate', warnings.get(item.id)));
    if (item.status !== 'open') meta.append(element('b', 'outcome ' + item.status, item.status.toUpperCase()));
    if (item.event === 'reoffer') meta.append(element('b', '', 'REOFFER'));
    meta.append(
      element('b', 'trader', item.buyerTrader.toUpperCase()),
      '· ' + clock.format(Date.parse(item.updatedAt)).toUpperCase(),
    );
    if (amend)
      meta.append(
        button(
          'AMENDED ✓',
          () => {
            prefs.ack[item.id] = item.eventRevision;
            selected.delete(item.id);
            remember(item);
            save();
            renderFeed();
          },
          'ack',
          'Acknowledge amendment',
        ),
      );
    body.append(pick, meta);
    const remove = button('×', () => removeRows([item]), 'remove', 'Remove from board');
    if (item.status === 'open') li.append(replyButton([item]));
    li.append(body, remove);
    li.draggable = open(item);
    li.onclick = event => {
      if (open(item) && !event.target.closest('button')) select(item);
    };
    li.ondragstart = (event) => {
      if (!open(item)) return event.preventDefault();
      const selection = chosen();
      const grab =
        !isPending(item) && !selection.some(isPending) && selection.length >= 2 ? selection : [item];
      startEnquiryDrag(event, li, grab);
    };
    li.ondragend = endDrag;
    return li;
  }
  const rows = feedGroups(visibleItems).flatMap(members => {
    if (members.length === 1) return [recordRow(members[0])];
    const children = expanded.has(members[0].batchId) ? members : members.filter(isPending);
    return [batchHeader(members), ...children.map(item => {
      const li = recordRow(item);
      li.classList.add('batch-member');
      return li;
    })];
  });
  ul.replaceChildren(...(rows.length ? rows : [element('li', 'empty', 'NO ENQUIRIES')]));
  ul.scrollTop = scroll;
  if (focusId) ul.querySelector('[data-id="' + focusId + '"] .pick')?.focus({ preventScroll: true });
  $('clear-inactive').disabled = !visibleItems.some(item => item.status !== 'open');
  setSendLabel();
}

function clearMarkers() {
  document.querySelectorAll('[data-drop]').forEach((el) => delete el.dataset.drop);
}
function beginDrag(data) {
  dragging = data;
  if (busy) dragging.port = chrome.runtime.connect({ name: 'board-drag' });
}
function endDrag() {
  if (!dragging) return;
  dragging.port?.disconnect();
  dragging = undefined;
  clearMarkers();
  document.querySelectorAll('[data-dragging]').forEach((el) => delete el.dataset.dragging);
  renderFeed();
}
function move(id, group, target, after) {
  if (id === target) return;
  const row = prefs.chats.find((c) => c.id === id);
  if (!row) return;
  const next = prefs.chats.filter((c) => c.id !== id);
  let index = target ? next.findIndex((c) => c.id === target) + Number(after) : next.length;
  if (index < 0) return;
  if (next.some((c) => c.group === group && c.name === row.name)) {
    actionError('CHAT ALREADY SAVED');
    return;
  }
  row.group = group;
  next.splice(index, 0, row);
  prefs.chats = next;
  save();
  renderChats();
}
function menuClose() {
  clearTimeout(menuTimer);
  document.querySelector('.chat-menu')?.remove();
}
function menu(row, chat, handle) {
  const previous = row.querySelector('.chat-menu');
  menuClose();
  if (previous) return;
  const actions = element('div', 'chat-menu');
  actions.setAttribute('role', 'menu');
  function later() {
    clearTimeout(menuTimer);
    menuTimer = setTimeout(menuClose, 1800);
  }
  actions.onmouseenter = () => clearTimeout(menuTimer);
  actions.onmouseleave = later;
  actions.onfocusin = () => clearTimeout(menuTimer);
  actions.onfocusout = later;
  actions.append(
    button('RENAME', () => {
      menuClose();
      editing = chat.id;
      renderChats();
      $(chat.group).querySelector('input')?.focus();
    }),
    button('SEND SELECTED', () => {
      menuClose();
      void act('send', chosen(), chat);
    }),
    button('REMOVE', () => {
      menuClose();
      prefs.chats = prefs.chats.filter((c) => c.id !== chat.id);
      save();
      renderChats();
    }),
  );
  actions.children[1].disabled = !selected.size || busy;
  row.append(actions);
  if (
    actions.getBoundingClientRect().bottom > row.parentElement.getBoundingClientRect().bottom &&
    row.offsetTop > actions.offsetHeight
  )
    actions.classList.add('up');
  if (document.activeElement !== handle) later();
  else {
    handle.onblur = later;
    handle.onmouseleave = later;
  }
}
function renderChats() {
  if (!prefs) return;
  menuClose();
  for (const group of ['supplier', 'buyer']) {
    const ul = $(group),
      scroll = ul.scrollTop;
    const rows = prefs.chats
      .filter((c) => c.group === group)
      .map((chat) => {
        const row = element('li', 'chat');
        row.dataset.chat = chat.id;
        if (editing === chat.id) {
          row.classList.add('renaming');
          const field = element('input');
          field.value = chat.label;
          field.maxLength = 250;
          field.setAttribute('aria-label', 'Chat name');
          const done = () => {
            if (!field.value.trim()) return;
            chat.label = field.value.trim();
            editing = '';
            save();
            renderChats();
          };
          field.onkeydown = (e) => {
            if (e.key === 'Enter') done();
            if (e.key === 'Escape') {
              editing = '';
              renderChats();
            }
          };
          row.append(
            field,
            button('SAVE', done),
            button('CANCEL', () => {
              editing = '';
              renderChats();
            }),
          );
          return row;
        }
        const handle = button('⋯', () => menu(row, chat, handle), 'handle', 'Manage ' + chat.label);
        const badge = element('span', 'badge');
        badge.hidden = true;
        row.append(
          button(chat.label, () => act('open', [], chat), 'target'),
          badge,
          handle,
        );
        handle.onkeydown = (e) => {
          if (!e.altKey || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
          e.preventDefault();
          const list = prefs.chats.filter((c) => c.group === group),
            index = list.indexOf(chat),
            direction = e.key;
          if (direction === 'ArrowLeft' || direction === 'ArrowRight')
            move(chat.id, group === 'buyer' ? 'supplier' : 'buyer', null, false);
          else {
            const other = list[index + (direction === 'ArrowUp' ? -1 : 1)];
            if (other) move(chat.id, group, other.id, direction === 'ArrowDown');
          }
          document.querySelector('[data-chat="' + chat.id + '"] .handle')?.focus();
        };
        row.draggable = true;
        row.ondragstart = (e) => {
          beginDrag({ chatId: chat.id });
          menuClose();
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-eco-board', 'chat');
          e.dataTransfer.setDragImage(row, 16, 10);
        };
        row.ondragend = endDrag;
        return row;
      });
    ul.replaceChildren(
      ...(rows.length
        ? rows
        : [element('li', 'empty', group === 'supplier' ? 'NO SUPPLIERS SAVED' : 'NO BUYERS SAVED')]),
    );
    ul.scrollTop = scroll;
  }
  showQueue();
  void unread();
}
for (const group of ['supplier', 'buyer']) {
  const ul = $(group);
  ul.ondragover = (e) => {
    if (!dragging) return;
    const row = e.target.closest('[data-chat]');
    clearMarkers();
    if ((dragging.refs && !row) || (dragging.chatId && row?.dataset.chat === dragging.chatId)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = dragging.refs ? 'copy' : 'move';
    if (!row) ul.dataset.drop = 'end';
    else if (dragging.refs) row.dataset.drop = 'send';
    else {
      const r = row.getBoundingClientRect();
      row.dataset.drop = e.clientY >= r.top + r.height / 2 ? 'after' : 'before';
    }
  };
  ul.ondragleave = (e) => {
    if (!ul.contains(e.relatedTarget)) clearMarkers();
  };
  ul.ondrop = (e) => {
    if (!dragging || !e.dataTransfer.types.includes('application/x-eco-board')) return;
    const row = e.target.closest('[data-chat]'),
      pos = row?.dataset.drop || ul.dataset.drop;
    if (!pos) return;
    e.preventDefault();
    const drag = dragging;
    endDrag();
    if (drag.chatId) move(drag.chatId, group, row?.dataset.chat, pos === 'after');
    else if (row && pos === 'send') {
      const entries = drag.refs.map((r) => find(r.id));
      if (entries.some((i, n) => !i || removed.has(i.id) || i.key !== drag.refs[n].key)) {
        actionError('ENQUIRY CHANGED. SELECT AGAIN.');
        return;
      }
      const chat = prefs.chats.find((c) => c.id === row.dataset.chat);
      if (chat) void act('send', entries, chat);
    }
  };
}
async function unread() {
  if (!prefs?.chats.length || !active || document.hidden) return;
  const owner = account;
  const result = await call({ action: 'inspect', names: prefs.chats.map((c) => c.name) }).catch(() => null);
  if (!result || owner !== account || !prefs) return;
  for (const chat of prefs.chats) {
    const badge = $(chat.group).querySelector('[data-chat="' + chat.id + '"] .badge');
    if (badge) {
      const count = result[chat.name];
      badge.hidden = !count;
      badge.textContent = count || '';
    }
  }
}
for (const control of document.querySelectorAll('[data-add]'))
  control.onclick = async () => {
    const owner = account,
      group = control.dataset.add;
    const { name, kind } = (await call({ action: 'inspect' })) || {};
    if (!prefs || owner !== account) return;
    actionError();
    if (!name) {
      actionError('OPEN A WHATSAPP CHAT');
      return;
    }
    if (prefs.chats.some((c) => c.group === group && c.name === name)) {
      actionError('CHAT ALREADY SAVED');
      return;
    }
    if (prefs.chats.length >= 100) {
      actionError('CHAT SHORTCUT LIMIT REACHED');
      return;
    }
    prefs.chats.push({ id: crypto.randomUUID(), name, label: name, group, kind });
    save();
    renderChats();
  };
function toggleOpening(edit) {
  $('opening').hidden = !edit;
  $('edit-opening').textContent = edit ? 'DONE' : 'EDIT';
  $('edit-opening').setAttribute('aria-expanded', String(edit));
}
$('edit-opening').onclick = () => {
  toggleOpening($('opening').hidden);
  if (!$('opening').hidden) $('opening').focus();
};
$('opening').oninput = () => {
  prefs.opening = $('opening').value;
  save();
  setSendLabel();
};
$('use-template').onchange = () => {
  prefs.useTemplate = $('use-template').checked;
  save();
  setSendLabel();
};
$('send').onclick = () => act('send', chosen());
$('clear-inactive').onclick = () =>
  removeRows(items.filter(item => !removed.has(item.id) && item.status !== 'open'));
$('close-board').onclick = () => window.parent.postMessage('eco-spc-close', 'https://web.whatsapp.com');
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') menuClose();
});
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.chat-menu,.handle')) menuClose();
});
window.addEventListener('message', (e) => {
  if (e.origin !== 'https://web.whatsapp.com' || e.source !== parent || e.data?.type !== 'eco-spc-visibility')
    return;
  const expanded = e.data.expanded === true;
  if (active === expanded) return;
  active = expanded;
  recheck();
});
document.addEventListener('visibilitychange', recheck);
setInterval(() => {
  if (active && !document.hidden && Date.now() >= nextCheck) void refresh();
}, 2000);
setInterval(() => {
  if ((!active || document.hidden) && Date.now() >= nextCheck) void refresh();
}, 30000);
setInterval(() => {
  void unread();
}, 4000);
let quoteTime = 0;
async function market() {
  if (!active || document.hidden || Date.now() - quoteTime < 60000) return;
  quoteTime = Date.now();
  let q;
  try {
    const r = await fetch('https://spc.fcuno.com/api/market/brent', {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5500),
    });
    if (r.ok) q = verifiedQuote(await r.json());
  } catch {}
  const watch = $('brent'),
    path = watch.querySelector('path'),
    price = watch.querySelector('strong'),
    change = watch.querySelector('small');
  if (!q) {
    price.textContent = 'BRENT';
    change.textContent = 'UNAVAILABLE';
    delete change.dataset.sign;
    path.removeAttribute('d');
    watch.title = 'VERIFIED ICE BRENT UNAVAILABLE';
    return;
  }
  const min = Math.min(...q.points),
    range = Math.max(...q.points) - min;
  path.setAttribute(
    'd',
    q.points
      .map(
        (p, i) =>
          (i ? 'L' : 'M') +
          ((i * 168) / (q.points.length - 1) + 1).toFixed(1) +
          ' ' +
          (range ? 26 - (24 * (p - min)) / range : 14).toFixed(1),
      )
      .join(' '),
  );
  const signed = (n) => (n > 0 ? '+' : '') + n.toFixed(2);
  price.textContent = '$' + q.price.toFixed(2);
  change.textContent = signed(q.change) + ' ' + signed(q.changePercent) + '%';
  change.dataset.sign = q.change >= 0 ? 'up' : 'down';
  watch.title =
    'ICE BRENT ' +
    q.contract +
    ' · ' +
    q.delayedMinutes +
    ' MIN DELAY · ' +
    new Date(q.updatedAt).toLocaleString();
}
void market();
setInterval(() => void market(), 60000);
void refresh();
