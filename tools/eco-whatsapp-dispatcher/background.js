importScripts('whatsapp-page.js');

const url = 'https://eco.fcuno.com/api/enquiries/dispatcher';
const whatsAppOrigin = 'https://web.whatsapp.com';
const local = chrome.storage.local;
const securedStorage = local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const session = chrome.storage.session;
let active = false; // The entire paired centre shares one queue, even across tabs.
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// A paired, polling dispatcher may let the display sleep. Stop the system wake
// request if the tab stops checking in, even when there is no further poll.
let awakeTab, wakeTimer;
function setWarning(show) {
  void chrome.action.setBadgeText({ text: show ? '!' : '' }).catch(() => {});
}
function releaseWake() {
  clearTimeout(wakeTimer);
  if (awakeTab !== undefined) chrome.power?.releaseKeepAwake();
  awakeTab = undefined;
}
function renewWake(id) {
  clearTimeout(wakeTimer);
  if (awakeTab === undefined) {
    if (!chrome.power) return;
    try { chrome.power.requestKeepAwake('system'); }
    catch { return; } // Power policy must not block an authenticated delivery.
  }
  awakeTab = id;
  wakeTimer = setTimeout(releaseWake, 25000);
}
chrome.tabs.onRemoved.addListener(id => { if (id === awakeTab) releaseWake(); });
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === awakeTab && change.status === 'loading') releaseWake();
});

async function credential() {
  await securedStorage;
  const { token, paused } = await local.get(['token', 'paused']);
  return { token: tokenFormat.test(token ?? '') ? token : '', paused: paused === true };
}

class DispatcherError extends Error {}

async function request(action, token, job, timeout = 12000) {
  const response = await fetch(url, {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ action, ...(job ? { id: job.id, claimToken: job.claimToken } : {}) }),
  });
  if (response.status === 401) {
    // A replaced code cannot recover by polling. A rejected new code must
    // never disconnect a different, valid pairing on this computer.
    const message = 'Code expired or replaced. Reconnect to ECO.';
    if ((await credential()).token === token) {
      releaseWake();
      setWarning(true);
      await local.set({ token: '', paused: false });
      await session.set({ lastPoll: 0, connectionIssue: message });
    }
    throw new DispatcherError(message);
  }
  if (response.status === 403) throw new DispatcherError('ECO access denied. Check the connection.');
  if (!response.ok && response.status < 500 && ![408, 429].includes(response.status)) {
    throw new DispatcherError('ECO refused the request.');
  }
  if (!response.ok) throw new Error('ECO connection unavailable.');
  return response.json();
}

async function withTab(tabId, action) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || new URL(tab.url).origin !== whatsAppOrigin) throw new Error('WhatsApp Web tab required.');
  const target = { tabId };
  await chrome.debugger.attach(target, '1.3');
  try {
    const command = (method, params) => chrome.debugger.sendCommand(target, method, params);
    const evaluate = async (method, ...args) => {
      const expression = `location.origin === ${JSON.stringify(whatsAppOrigin)}
        ? (${whatsappPage.toString()})()[${JSON.stringify(method)}](...${JSON.stringify(args)}) : null`;
      const result = await command('Runtime.evaluate', { expression, returnByValue: true });
      if (!result?.result || result.exceptionDetails) throw new DispatcherError('Check WhatsApp Web.');
      return result.result.value;
    };
    return await action(command, evaluate);
  } finally {
    await chrome.debugger.detach(target).catch(() => {});
  }
}

async function click(command, point, beforePress) {
  await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
  if (beforePress) await beforePress();
  await command('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await command('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
}

async function waitFor(delays, check) {
  for (const delay of delays) {
    await wait(delay);
    const result = await check();
    if (result) return result;
  }
  return null;
}

async function checkConnection(token) {
  const latest = await credential();
  if (latest.paused || latest.token !== token) throw new DispatcherError('Dispatcher paused or changed.');
}

async function checkTab(tabId) {
  const tabs = await chrome.tabs.query({ url: whatsAppOrigin + '/*' });
  if (tabs.length !== 1 || tabs[0].id !== tabId || tabs[0].discarded || tabs[0].incognito) {
    throw new DispatcherError('Keep one dedicated WhatsApp Web tab open.');
  }
}

async function send(tabId, token, job, beforeUncertainDelivery) {
  const { groupName, message } = job;
  return withTab(tabId, async (command, evaluate) => {
    async function checkSession(type = 'check-active') {
      await checkTab(tabId);
      await checkConnection(token);
      const result = await chrome.tabs.sendMessage(tabId, { type }, { frameId: 0 });
      if (result?.ready !== true) throw new DispatcherError('WhatsApp session changed.');
    }
    await checkSession('prepare');
    if (!await evaluate('focusSearch')) throw new DispatcherError('Check WhatsApp search.');
    let staged = false, pressed = false;
    try {
      await command('Input.insertText', { text: groupName });
      const findGroup = async () => {
        const result = await evaluate('openGroup', groupName);
        if (result === 'duplicate') throw new DispatcherError('Several groups have the same name.');
        if (result === 'changed') throw new DispatcherError('WhatsApp search changed.');
        return result;
      };
      // Search can briefly show stale rows while WhatsApp updates its list.
      const row = await waitFor([250, 350, 500, 650, 850, 1000, 1200, 1500, 2000], async () => {
        if (!await findGroup()) return null;
        await wait(500);
        return findGroup();
      });
      if (!row) throw new DispatcherError('Group not found. Check WhatsApp.');
      await click(command, row, async () => {
        await checkSession();
        const current = await findGroup();
        if (!current || current.x !== row.x || current.y !== row.y) throw new DispatcherError('Search result moved.');
      });
      const open = () => evaluate('groupOpen', groupName);
      if (!await waitFor([120, 200, 350, 500, 750, 1000, 1200, 1500, 1900], open)) {
        throw new DispatcherError('Group did not open.');
      }
      // Allow an existing draft or outgoing message to render with the conversation.
      await wait(300);
      await checkSession();
      if (await evaluate('matchingOutgoing', groupName, message)) {
        beforeUncertainDelivery();
        throw new DispatcherError('Matching message found. Check the group.');
      }
      if (await evaluate('matchingDraft', groupName, message)) {
        beforeUncertainDelivery();
        throw new DispatcherError('Matching draft found. Check the group.');
      }
      if (!await evaluate('focusEmptyComposer', groupName)) throw new DispatcherError('Check the group and any existing draft.');
      // An interrupted paste can leave a sendable draft, even if the command throws.
      beforeUncertainDelivery();
      staged = true;
      await command('Input.insertText', { text: message });
      const submission = () => evaluate('submission', groupName, message);
      if (!await waitFor([100, 200, 350, 600, 1000, 1400], async () => {
        if (!await open()) throw new DispatcherError('WhatsApp changed groups.');
        return submission();
      })) throw new DispatcherError('Check the message and Send button.');

      await checkConnection(token);
      const started = performance.now(), wallTime = Date.now();
      const permit = await request('reserve', token, job);
      if (permit?.accepted !== true || permit.sendWindowMs !== 10000) throw new DispatcherError('Send not authorised.');
      const point = await submission();
      if (!point) throw new DispatcherError('WhatsApp changed before sending.');
      await click(command, point, async () => {
        await checkSession();
        const current = await submission();
        if (!current || current.x !== point.x || current.y !== point.y ||
            performance.now() - started >= permit.sendWindowMs || Date.now() - wallTime >= permit.sendWindowMs) {
          throw new DispatcherError('Send interrupted. Check the group.');
        }
        renewWake(tabId);
        pressed = true;
      });
      const tick = await waitFor([200, 300, 500, 750, 1000, 1250, 1500, 2000, 2000, 2500, 3000, 3000], async () => {
        if (!await open()) throw new DispatcherError('WhatsApp changed groups.');
        return evaluate('acknowledged', groupName, message);
      });
      if (!tick) throw new DispatcherError('No tick. Check the group before retrying.');
    } finally {
      // Any draft after the press may belong to the operator.
      if (staged && !pressed) await evaluate('clearOwnDraft', groupName, message).catch(() => {});
      await evaluate('clearSearch', groupName).catch(() => {});
    }
  });
}

// Only these terminal reports are idempotent for a given claim. Keep the
// receipt in extension-only session memory across worker restarts. Never
// persist message text, the group, or anything that can repeat the click.
async function report(token, receipt) {
  const { action, expires } = receipt;
  if (!['sent', 'review', 'failed-before-send'].includes(action)) throw new Error('Invalid report.');
  const delays = [0, 500, 1500];
  for (const [attempt, delay] of delays.entries()) {
    if (delay) await wait(delay);
    if (Date.now() >= expires) break;
    let result;
    try {
      result = await request(action, token, receipt, 4000);
    } catch (error) {
      if (error instanceof DispatcherError) break;
      if (attempt === delays.length - 1) throw error;
      continue;
    }
    if (result?.accepted !== true) break;
    await session.remove('receipt');
    await session.set({ connectionIssue: '' });
    setWarning(action !== 'sent');
    return { sent: action === 'sent' };
  }
  await session.remove('receipt');
  await session.set({ lastIssue: 'Status unconfirmed. Check ECO and WhatsApp.' });
  setWarning(true);
  return { sent: false };
}

async function processQueue(tabId, reportOnly) {
  const { token, paused } = await credential();
  if (!token || paused) return;
  const { receipt, lastIssue: previousIssue } = await session.get(['receipt', 'lastIssue']);
  if (receipt) return report(token, receipt);
  if (reportOnly) return;

  await checkTab(tabId);
  const claim = await request('claim', token);
  if (claim.paused === true) {
    await local.set({ paused: true });
    releaseWake();
    await session.remove('lastPoll');
    return;
  }
  const { job } = claim;
  let action = 'failed-before-send', lastIssue = '';
  try {
    await checkConnection(token);
    await session.set({ lastPoll: Date.now(), connectionIssue: '' });
    renewWake(tabId);
    if (!job) {
      setWarning(Boolean(previousIssue));
      return { idle: true };
    }
    await send(tabId, token, job, () => { action = 'review'; });
    action = 'sent';
  } catch (error) {
    if (!job) return;
    lastIssue = error instanceof DispatcherError ? error.message : 'Check WhatsApp and ECO.';
  }

  const pending = { action, id: job.id, claimToken: job.claimToken, expires: Date.now() + 42000 };
  await session.set({ receipt: pending, lastIssue });
  return report(token, pending);
}

const alarmName = 'check-dispatcher';
const stale = last => !last || Date.now() - last >= 15000 || Date.now() < last;
async function checkPolling() {
  if (active) return;
  const { token, paused } = await credential();
  if (!token || paused) return;
  const { lastPoll } = await session.get('lastPoll');
  if (!stale(lastPoll)) return;
  setWarning(true);
  // Only ask an existing content script to check readiness. No navigation,
  // activation, direct claims, or selection between multiple sessions.
  const tabs = await chrome.tabs.query({ url: whatsAppOrigin + '/*' });
  if (tabs.length === 1 && !active) {
    await chrome.tabs.sendMessage(tabs[0].id, { type: 'check-poll' }, { frameId: 0 }).catch(() => {});
  }
}
// A previous unpacked manifest can still be active until Chrome reloads it.
if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === alarmName) void checkPolling().catch(() => {});
  });
  chrome.alarms.get(alarmName).then(alarm => {
    if (!alarm) return chrome.alarms.create(alarmName, { periodInMinutes: 0.5 });
  }).catch(() => {}); // Normal polling works independently.
}

async function popup(input) {
  if (input.type === 'configure') {
    if (!tokenFormat.test(input.code ?? '')) throw new DispatcherError('Check the connection code.');
    if (active) throw new DispatcherError('Dispatcher busy. Try again shortly.');
    active = true;
    try {
      await securedStorage;
      await request('heartbeat', input.code);
      await session.clear();
      setWarning(false);
      await local.set({ token: input.code, paused: false });
    } finally { active = false; }
  }
  if (input.type === 'pause') {
    await securedStorage;
    const { token } = await credential();
    if (!token) throw new DispatcherError('Reconnect to ECO.');
    // Stop locally even when the network is down. Resume only after ECO confirms.
    if (!input.paused) {
      await request('heartbeat', token);
      await session.set({ connectionIssue: '' });
    }
    await local.set({ paused: input.paused === true });
    if (input.paused === true) {
      releaseWake();
      setWarning(false);
      await session.remove('lastPoll');
      await request('pause', token, undefined, 4000).catch(async error => {
        if (!(await credential()).token) throw error;
        throw new DispatcherError('Paused here. ECO will detect the missed polls.');
      });
    }
  }
  const { token, paused } = await credential();
  if (!token) return { connected: false, status: (await session.get('connectionIssue')).connectionIssue };
  if (paused) return { connected: true, paused };
  const { lastPoll, lastIssue, connectionIssue, receipt } = await session.get(['lastPoll','lastIssue','connectionIssue','receipt']);
  const status = receipt ? 'Updating ECO. Check before resending.' : active ? 'Checking delivery' :
    connectionIssue || (stale(lastPoll) ? 'Waiting for WhatsApp Web. Check the tab and search box.' : 'Polling ECO');
  return { connected: true, status, lastIssue };
}

chrome.runtime.onMessage.addListener((input, sender, respond) => {
  async function handle() {
    if (sender.url === chrome.runtime.getURL('connect.html')) return popup(input);
    const id = sender.tab?.id;
    if (!['poll', 'report-only'].includes(input.type) || !Number.isInteger(id) || !sender.url || new URL(sender.url).origin !== whatsAppOrigin ||
        sender.frameId !== 0) throw new Error('Invalid dispatcher request.');
    if (active) return {};
    active = true;
    try {
      return await processQueue(id, input.type === 'report-only');
    } catch (error) {
      const connectionIssue = error instanceof DispatcherError ? error.message : 'ECO unavailable. Check the connection.';
      setWarning(true);
      await session.set({ connectionIssue });
      throw error;
    } finally { active = false; }
  }
  handle().then(result => respond({ ok: true, ...result })).catch(error => respond({
    ok: false, message: error instanceof DispatcherError ? error.message : 'ECO connection unavailable.',
  }));
  return true;
});
