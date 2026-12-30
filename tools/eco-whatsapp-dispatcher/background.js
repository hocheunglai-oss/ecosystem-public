const url = 'https://eco.fcuno.com/api/enquiries/dispatcher';
const whatsAppOrigin = 'https://web.whatsapp.com';
const local = chrome.storage.local;
const securedStorage = local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const session = chrome.storage.session;
let active = false, changing = false, delivering = false, rotating = false; // The entire paired centre shares one queue, even across tabs.
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// A paired, polling dispatcher may let the display sleep. Stop the system wake
// request if the tab stops checking in, even when there is no further poll.
let awakeTab, wakeTimer, pollTimer;
function setWarning(show) {
  void chrome.action.setBadgeText({ text: show ? '!' : '' }).catch(() => {});
}
function releaseWake() {
  clearTimeout(pollTimer);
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
  const { token, nextToken, paused } = await local.get(['token', 'nextToken', 'paused']);
  return { token: tokenFormat.test(token ?? '') ? token : '', nextToken, paused: paused === true };
}

class DispatcherError extends Error {}

async function request(action, token, job, timeout = 12000) {
  const response = await fetch(url, {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ action, ...(action === 'renew' ? { nextCode: job.nextCode } : job ? { id: job.id, claimToken: job.claimToken } : {}) }),
  });
  if (response.status === 401) {
    // A replaced code cannot recover by polling. A rejected new code must
    // never disconnect a different, valid pairing on this computer.
    const message = 'Code expired or replaced. Reconnect to ECO.';
    if ((await credential()).token === token) {
      releaseWake();
      setWarning(true);
      await local.set({ token: '', nextToken: null, paused: false });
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

// Persist the proposal before contacting ECO. If the reply is lost, even
// across a restart, prove possession of the same replacement before polling.
async function rotate(token, nextToken) {
  rotating = true;
  try {
    if (!nextToken) {
      nextToken = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
      await local.set({ nextToken });
    }
    const result = await request('renew', token, { nextCode: nextToken }, 6000);
    if (typeof result?.renewed !== 'boolean') throw new Error('Renewal unconfirmed.');
    const current = result.renewed ? nextToken : token;
    await local.set({ token: current, nextToken: null });
    return current;
  } finally {
    rotating = false;
  }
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

class DuplicateGroup extends DispatcherError {}

function groupSession(tabId, documentId, token, groupName) {
  const target = documentId ? { documentId } : { frameId: 0 };
  async function evaluate(step, ...args) {
    const reply = await chrome.tabs.sendMessage(tabId, { type: 'delivery', step, args }, target);
    if (reply?.ready !== true) throw new DispatcherError('WhatsApp session changed.');
    return reply.result;
  }
  async function checkSession(type = 'check-active') {
    await checkTab(tabId);
    await checkConnection(token);
    const result = await chrome.tabs.sendMessage(tabId, { type }, target);
    if (result?.ready !== true) throw new DispatcherError('WhatsApp session changed.');
  }
  async function openGroup() {
    try {
      if (!await evaluate('startSearch', groupName)) throw new DispatcherError('Check WhatsApp search.');
      const findGroup = async (select = false) => {
        const result = await evaluate('openGroup', groupName, select);
        if (result === 'duplicate') throw new DuplicateGroup('Several groups have the same name.');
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
      await checkSession();
      if (!await findGroup(true)) throw new DispatcherError('Search result changed.');
      const open = () => evaluate('groupOpen', groupName);
      if (!await waitFor([120, 200, 350, 500, 750, 1000, 1200, 1500, 1900], open)) {
        throw new DispatcherError('Group did not open.');
      }
    } finally {
      await evaluate('clearSearch', groupName).catch(() => {});
    }
    await wait(300); // Give saved drafts time to render.
  }
  return { evaluate, checkSession, openGroup };
}

// Persist only the WhatsApp row identity and a digest of the text already
// verified in its group. A recovery record can never construct a message.
async function fingerprint(group, body) {
  const bytes = new TextEncoder().encode(JSON.stringify([group, body]));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].join('.');
}
async function proofs() {
  await securedStorage;
  return (await local.get('proofs')).proofs || [];
}
async function saveProof(job, value) {
  const remaining = (await proofs()).filter(item => item.claimToken !== job.claimToken);
  if (value) remaining.push(value);
  await local.set({ proofs: remaining });
}

async function deliver(tabId, documentId, token, job, onAction) {
  const { groupName, message } = job;
  let staged = false, reserved = false, pressed = false;
  const { evaluate, checkSession, openGroup } = groupSession(tabId, documentId, token, groupName);
  await checkSession('prepare');
  try {
    await openGroup();
    await checkSession();
    if (await evaluate('matchingDraft', groupName, message)) {
      onAction('review');
      throw new DispatcherError('Matching draft found. Check the group.');
    }
    if (!await evaluate('focusEmptyComposer', groupName)) {
      onAction('review');
      throw new DispatcherError('Check the group and any existing draft.');
    }
    onAction('review');
    staged = true;
    if (!await evaluate('stage', groupName, message)) throw new DispatcherError('Check the staged message.');
    if (!await waitFor([100, 200, 350, 600, 1000, 1400], async () => {
      if (!await evaluate('groupOpen', groupName)) throw new DispatcherError('WhatsApp changed groups.');
      return evaluate('submission', groupName, message);
    })) throw new DispatcherError('Check the message and Send button.');

    await checkSession();
    const started = performance.now(), wallTime = Date.now();
    reserved = true; // Even a lost HTTP response could have granted the permit.
    const permit = await request('reserve', token, job);
    if (permit?.accepted !== true || permit.sendWindowMs !== 10000) throw new DispatcherError('Send not authorised.');
    await checkSession();
    const deadline = wallTime + permit.sendWindowMs;
    if (performance.now() - started >= permit.sendWindowMs || Date.now() >= deadline) {
      throw new DispatcherError('Send interrupted. Check the group.');
    }
    renewWake(tabId);
    pressed = true; // Losing the tab response does not prove the click failed.
    if (!await evaluate('submission', groupName, message, deadline)) {
      throw new DispatcherError('WhatsApp changed before sending.');
    }
    let pinned;
    try {
      const delays = [200, 300, 500, 750, 1000, 1250, 1500, 2000, 2000, 2500, 3000, 3000, ...Array(14).fill(3000)];
      for (const delay of delays) {
        await wait(delay);
        renewWake(tabId);
        const result = await evaluate('acknowledged', groupName, message);
        if (result === true) return 'sent';
        if (!pinned && result?.id) {
          const digest = await fingerprint(groupName, result.expected);
          pinned = { id: job.id, claimToken: job.claimToken, rowId: result.id, digest, started: Date.now(), next: Date.now() + 60000 };
          await saveProof(job, pinned);
        }
      }
    } catch (error) {
      if (!pinned) throw error;
      // A lost tab or network cannot justify another click. Resume by ID.
      return 'deferred';
    }
    if (pinned) return 'watch';
    throw new DispatcherError('No tick. Check the group before retrying.');
  } catch (error) {
    if (error instanceof DuplicateGroup) onAction('duplicate');
    throw error;
  } finally {
    if (staged && !pressed) {
      const empty = await evaluate('clearOwnDraft', groupName, message).catch(() => false);
      if (!reserved && empty === true) onAction('failed-before-send');
    }
  }
}

// No paste, reservation or send path here. Ask ECO whether the original
// attempt is still current before revisiting the group, and only when idle.
async function revisit(tabId, documentId, token, proof) {
  const state = await request('watch', token, proof, 5000);
  if (state?.accepted === false) {
    await saveProof(proof, null);
    return;
  }
  if (state?.accepted !== true || !state.groupName) return;
  const { groupName } = state;
  const { evaluate, checkSession, openGroup } = groupSession(tabId, documentId, token, groupName);
  await checkSession('prepare');
  if (!await evaluate('groupOpen', groupName)) await openGroup();
  await checkSession();
  const row = await evaluate('checkReceipt', groupName, proof.rowId);
  for (const body of row?.bodies ?? []) {
    if (await fingerprint(groupName, body) !== proof.digest) continue;
    if (row.tick === true) return finish(token, proof, 'sent', '');
    if (row.failed === true) {
      // A retry control in WhatsApp is not a one-use ECO permit.
      await saveProof(proof, null);
      return finish(token, proof, 'review', 'WhatsApp reported a failure. Check the original message.');
    }
    return;
  }
  // A missing or edited row cannot be used as proof. Keep looking by ID,
  // but let the owner resolve it if it stays unavailable.
  if (!proof.reviewed && Date.now() - proof.started >= 180000) {
    await saveProof(proof, { ...proof, reviewed: true, next: Date.now() + 60000 });
    return finish(token, proof, 'review', 'Check the original WhatsApp message.');
  }
}


async function finish(token, job, action, lastIssue) {
  const receipt = { action, id: job.id, claimToken: job.claimToken,
    expires: action === 'sent' ? Number.MAX_SAFE_INTEGER : Date.now() + 42000 };
  if (action === 'sent') await local.set({ sentProof: receipt });
  await session.set({ receipt, lastIssue });
  return report(token, receipt);
}

async function pendingReport() {
  return (await session.get('receipt')).receipt || (await local.get('sentProof')).sentProof;
}

async function forgetReport(receipt) {
  if (receipt.action === 'sent') {
    if ((await proofs()).some(item => item.claimToken === receipt.claimToken)) await saveProof(receipt, null);
    await local.remove(['sentProof']);
  }
  await session.remove('receipt');
}

async function report(token, receipt) {
  const { action, expires } = receipt;
  if (!['sent', 'review', 'failed-before-send', 'duplicate', 'watch'].includes(action)) throw new Error('Invalid report.');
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
    await forgetReport(receipt);
    await session.set({ connectionIssue: '' });
    setWarning(action !== 'sent');
    return { sent: action === 'sent' };
  }
  await forgetReport(receipt);
  await session.set({ lastIssue: 'Status unconfirmed. Check ECO and WhatsApp.' });
  setWarning(true);
  return { sent: false };
}

async function processQueue(tabId, documentId, reportOnly, blocked) {
  clearTimeout(pollTimer);
  const current = await credential();
  if (!current.token || current.paused) return;
  const receipt = await pendingReport();
  const { lastIssue: previousIssue } = await session.get('lastIssue');
  if (receipt) return report(current.token, receipt);
  if (changing) return;
  let token = current.nextToken ? await rotate(current.token, current.nextToken) : current.token;
  if (reportOnly) {
    if (!blocked) return;
    await checkTab(tabId);
    await request('blocked', token, undefined, 6000);
    setWarning(true);
    await session.set({ lastPoll: 0, connectionIssue: 'Check WhatsApp Web. Screen blocked.' });
    return { reported: true };
  }

  await checkTab(tabId);
  const claim = await request('claim', token);
  if (claim.paused === true) {
    await local.set({ paused: true });
    releaseWake();
    await session.remove('lastPoll');
    return;
  }
  const { job } = claim;
  if (!job && claim.renew === true && !changing) token = await rotate(token);
  let action = 'failed-before-send', lastIssue = '';
  try {
    await checkConnection(token);
    await session.set({ lastPoll: Date.now(), lastTab: tabId, connectionIssue: '' });
    renewWake(tabId);
    if (!job) {
      const pending = await proofs();
      const proof = pending.find(item => item.next <= Date.now() || item.next > Date.now() + 60000);
      if (proof) {
        await saveProof(proof, { ...proof, next: Date.now() + 15000 });
        const result = await revisit(tabId, documentId, token, proof);
        if (result) return result;
      }
      setWarning(Boolean(previousIssue || pending.length));
      return { idle: true };
    }
    delivering = true;
    action = await deliver(tabId, documentId, token, job, value => { action = value; });
    if (action === 'watch' || action === 'deferred') {
      lastIssue = 'No tick. Checking the original message.';
      if (action === 'deferred') {
        await session.set({ lastIssue });
        setWarning(true);
        return { sent: false };
      }
    }
  } catch (error) {
    if (!job) throw error;
    lastIssue = error instanceof DispatcherError ? error.message : 'Check WhatsApp and ECO.';
  }

  return finish(token, job, action, lastIssue);
}

const alarmName = 'check-dispatcher';
const stale = last => !last || Date.now() - last >= 15000 || Date.now() < last;
async function checkPolling() {
  if (active || changing) return;
  const { token, paused } = await credential();
  if (!token || paused) return;
  const { lastPoll } = await session.get('lastPoll');
  if (!stale(lastPoll)) return;
  setWarning(true);
  // Only ask an existing content script to check readiness. No navigation,
  // activation, direct claims, or selection between multiple sessions.
  const tabs = await chrome.tabs.query({ url: whatsAppOrigin + '/*' });
  if (tabs.length === 1 && !active && !changing) {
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

async function disconnect() {
  // Let an idle queue check finish. Never interrupt a delivery or discard a
  // pending receipt, even if the service worker has just restarted.
  if (active && !delivering) await waitFor([50, 100, 200, 300], () => !active || delivering);
  const receipt = await pendingReport();
  if (active || (receipt && receipt.expires > Date.now()) || (await proofs()).length) {
    throw new DispatcherError('Delivery in progress. Try again shortly.');
  }
  const current = await credential();
  if (current.token) {
    let result;
    try {
      const token = current.nextToken ? await rotate(current.token, current.nextToken) : current.token;
      result = await request('disconnect', token, undefined, 6000);
    } catch {
      // A 401 has already removed an expired or replaced code. If the result
      // was lost, stop locally and keep the code only so revocation can retry.
      if ((await credential()).token) {
        const message = 'Disconnect unconfirmed. Retry disconnect.';
        await local.set({ paused: true });
        releaseWake();
        setWarning(true);
        await session.remove('lastPoll');
        await session.set({ connectionIssue: message });
        throw new DispatcherError(message);
      }
    }
    if (result?.accepted !== true && (await credential()).token) {
      throw new DispatcherError('Queue busy. Try again shortly.');
    }
  }
  releaseWake();
  await local.remove(['token', 'nextToken', 'paused', 'proofs', 'sentProof']);
  await session.clear();
  setWarning(false);
}

async function control(input) {
  if (input.type === 'disconnect') return disconnect();
  if (input.type === 'configure') {
    if (!tokenFormat.test(input.code ?? '')) throw new DispatcherError('Check the connection code.');
    const receipt = await pendingReport();
    if (active || (receipt && receipt.expires > Date.now()) || ((await credential()).token && (await proofs()).length)) throw new DispatcherError('Dispatcher busy. Try again shortly.');
    await securedStorage;
    await request('heartbeat', input.code);
    await session.clear();
    setWarning(false);
    await local.set({ token: input.code, nextToken: null, paused: false, proofs: [] });
  }
  if (input.type === 'pause') {
    let { token, nextToken } = await credential();
    if (!token) throw new DispatcherError('Reconnect to ECO.');
    // Stop locally even when the network is down. Resume only after ECO confirms.
    if (!input.paused) {
      if (nextToken) token = await rotate(token, nextToken);
      await request('heartbeat', token);
      await session.set({ connectionIssue: '' });
    }
    await local.set({ paused: input.paused === true });
    if (input.paused === true) {
      releaseWake();
      setWarning(false);
      await session.remove('lastPoll');
      try {
        if (nextToken) token = await rotate(token, nextToken);
        await request('pause', token, undefined, 4000);
      } catch (error) {
        if (!(await credential()).token) throw error;
        throw new DispatcherError('Paused here. ECO will detect the missed polls.');
      }
    }
  }
}

async function popup(input) {
  if (input.type !== 'state') {
    if (changing || rotating) throw new DispatcherError('Dispatcher busy. Try again shortly.');
    changing = true;
    try { await control(input); } finally { changing = false; }
  }
  const { token, paused } = await credential();
  const receipt = await pendingReport();
  const { lastPoll, lastTab, lastIssue, connectionIssue } = await session.get(['lastPoll','lastTab','lastIssue','connectionIssue']);
  if (!token) return { connected: false, status: 'Disconnected', lastIssue: connectionIssue };
  const issues = [connectionIssue, lastIssue].filter(Boolean).join('\n');
  if (paused) return { connected: true, paused, status: 'Paused', lastIssue: issues };
  if (receipt) return { connected: true, status: 'Updating ECO. Check before resending.', lastIssue };
  if (delivering) return { connected: true, status: 'Checking delivery' };
  if (connectionIssue) return { connected: true, status: 'Offline', lastIssue: issues };
  if (stale(lastPoll)) return { connected: true, status: 'Offline', lastIssue: lastIssue || 'Waiting for WhatsApp Web. Check the tab and search box.' };
  try { await checkTab(lastTab); }
  catch { return { connected: true, status: 'Offline', lastIssue: lastIssue || 'Keep one dedicated WhatsApp Web tab open.' }; }
  return { connected: true, status: 'Online', lastIssue };
}

chrome.runtime.onMessage.addListener((input, sender, respond) => {
  async function handle() {
    if (sender.url === chrome.runtime.getURL('connect.html')) return popup(input);
    const id = sender.tab?.id;
    if (!['poll', 'report-only'].includes(input.type) || !Number.isInteger(id) || !sender.url || new URL(sender.url).origin !== whatsAppOrigin ||
        sender.frameId !== 0) throw new Error('Invalid dispatcher request.');
    if (active || changing) return {};
    active = true;
    const reportOnly = input.type === 'report-only';
    let delay = 5500;
    try {
      const result = await processQueue(id, sender.documentId, reportOnly, input.blocked === true);
      if (reportOnly || result?.idle || result?.sent) delay = 2500;
      return result;
    } catch (error) {
      const connectionIssue = error instanceof DispatcherError ? error.message : 'ECO unavailable. Check the connection.';
      setWarning(true);
      await session.set({ connectionIssue });
      throw error;
    } finally {
      delivering = active = false;
      // Chrome may defer the page timer after a delivery or a blocked screen
      // as well as an idle claim. Only nudge the same paired, awake document.
      const { documentId } = sender;
      if (documentId && awakeTab === id) pollTimer = setTimeout(() => {
        if (active || changing || awakeTab !== id) return;
        void chrome.tabs.sendMessage(id, { type: 'check-poll' }, { documentId }).catch(() => {});
      }, delay);
    }
  }
  handle().then(result => respond({ ok: true, ...result })).catch(error => respond({
    ok: false, message: error instanceof DispatcherError ? error.message : 'ECO connection unavailable.',
  }));
  return true;
});
