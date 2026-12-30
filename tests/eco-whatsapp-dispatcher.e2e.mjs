import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { chromium } from '@playwright/test';

const directory = new URL('../tools/eco-whatsapp-dispatcher/', import.meta.url);
const [background, whatsappPage] = await Promise.all(['background.js', 'whatsapp-page.js'].map(name => readFile(new URL(name, directory), 'utf8')));
const manifest = JSON.parse(await readFile(new URL('manifest.json',directory),'utf8'));
assert.ok(!manifest.permissions.includes('debugger'));
const group = 'Test Group';
const text = 'Synthetic report\nECO-00000001';
const code = 'a'.repeat(43);
const chromeUrl = 'chrome-extension://synthetic/connect.html';
const waUrl = 'https://web.whatsapp.com/';
const job = { id: 'example-job', claimToken: 'example-claim', groupName: group, message: text };
const bundle = Array.from({length:7},(_,i) => 'TEST VESSEL ' + i + ' (9876543) / SG ' + (10+i) + ' JAN / VLSFO 100 MT').join('\n\n');
const longBatch = Array.from({length:20},(_,i) => 'TEST SHIP ' + i + ' (9876543) / SG ' + (10+i) + ' JAN / VLSFO 100 MT').join('\n\n');

const shorter = '*AMENDED*\nTEST MERIDIAN (9876543) / SG 20 - 27 NOV / VLSFO 490 MT';
function fakeWhatsApp({ richEditor, inputSearch, covered, duplicate, draft, pending, prior, plain, priorPending, slow, changeSearch, retyped, reply, delayedDuplicate, identified, latePending, redraw, noBubble, recycle, wrongBody, callTip, collapsed }) {
  return `<!doctype html><meta charset="utf-8"><style>
    #side { float:left; width:300px } #main { margin-left:310px } [role=row] { margin:6px; padding:12px }
    [role=textbox] { min-height:26px; padding:4px; border:1px solid; white-space:pre-wrap }
    #toolbar { display:flex } #composer { flex:auto; } #send { width:55px }
  </style>
  <div id="side">${inputSearch ? '<input id="search" role="textbox" aria-label="Search or start a new chat">' :
    '<div aria-label="Search or start a new chat" contenteditable="true" role="textbox" id="search"></div>'}
    <div id="pane-side"><div role="row" id="exact" hidden><span dir="auto" title="${group}">${group}</span></div>
    ${duplicate ? `<div role="row" class="duplicate" hidden><span title="${group}">${group}</span></div>` : ''}
    <div role="row" hidden><span title="${group} 2">${group} 2</span></div></div></div>
  <div id="main"><header></header><div id="messages"></div><div id="toolbar">
    <div aria-label="Unrelated chat" id="composer" contenteditable="true" role="textbox"></div>
    ${reply ? '<button aria-label="Cancel reply">Cancel</button>' : ''}
    <button id="send" aria-label="Send">Send</button></div></div>
  <div id="callTip" role="dialog" hidden style="position:fixed;right:15px;top:115px;width:255px">
    Now you can make voice and video calls<br>on WhatsApp Web.
    <button aria-label="Close"></button>
  </div>
  <script>
    const callTip=document.querySelector('#callTip');
    callTip.hidden=${callTip !== 'idle'};
    if (${callTip === 'recent'}) {
      callTip.replaceChildren('View recent calls, or start a new one with up to 32 people.',callTip.querySelector('button'));
      callTip.style.cssText='position:fixed;left:0;top:0;width:305px;height:40px;background:#222;color:white';
      callTip.hidden=false;
    }
    callTip.onclick=()=>{window.tipClicked=true;};
    const box=document.querySelector('#composer');
    // The live editor joins lines on insertText. Its plain-text paste handler
    // owns the native insertion and may finish asynchronously.
    const editor=${JSON.stringify(richEditor || '')};
    if(editor){
      box.addEventListener('input',()=>{
        if(box.innerText.includes('\\n'))box.innerText=box.innerText.replaceAll('\\n','');
      });
      box.addEventListener('paste',e=>{
        e.preventDefault();
        const value=e.clipboardData.getData('text/plain');
        if(editor==='ignore')return;
        if(editor==='flatten'){box.innerText=value.replaceAll('\\n',' ');return;}
        setTimeout(()=>{box.innerText=value;},20);
      });
    } else {
      box.addEventListener('paste',e=>{
        e.preventDefault();
        document.execCommand('insertText',false,e.clipboardData.getData('text/plain'));
      });
    }
    const prior=${JSON.stringify(prior || '')};
    if(prior){
      const row=document.createElement('div');row.className='message-out';
      const body=document.createElement('span');body.className=${JSON.stringify(plain ? '' : 'selectable-text')};body.innerText=prior.replaceAll('*','');
      const stamp=document.createElement('span');stamp.textContent=' 12:26 PM';stamp.setAttribute('aria-label','${priorPending ? 'Pending' : 'Sent'}');
      row.append(body,stamp);
      if(${Boolean(recycle)}) {
        const wrapper=document.createElement('div');wrapper.dataset.id='previous';
        row.removeAttribute('class');row.dataset.testid='msg-container';body.setAttribute('aria-label','You:');
        wrapper.append(row);messages.append(wrapper);
      }else if(${Boolean(redraw)}){
        const wrapper=document.createElement('div');wrapper.dataset.id='true_previous';
        row.dataset.testid='msg-container';wrapper.append(row);messages.append(wrapper);
      }else messages.append(row);
    }
    const slow=${JSON.stringify(slow || '')};
    search.addEventListener('input',()=>{
      const value=()=> (search.value ?? search.innerText).trim();
      if(${Boolean(inputSearch)})search.setAttribute('aria-label',value() ? '' : 'Search or start a new chat');
      if(value() && ${Boolean(changeSearch)}) search.innerText='Another search';
      const show=()=>{for(const row of document.querySelectorAll('[role=row]'))row.hidden=!value();};
      if(slow==='search') setTimeout(show,490);else show();
      if(value() && ${Boolean(delayedDuplicate)})setTimeout(()=>exact.after(exact.cloneNode(true)),55);
    });
    exact.addEventListener('click',()=>{
      if(${callTip === 'group' || callTip === 'incoming'})callTip.hidden=false;
      const open=()=>{box.setAttribute('aria-label','Type a message to group Test Group');box.textContent=${JSON.stringify(draft || '')};};
      if(slow==='open') setTimeout(open,445);else open();
      if(${Boolean(latePending)})setTimeout(()=>{
        const row=document.createElement('div');row.className='message-out';row.innerText=${JSON.stringify(text)};
        document.querySelector('#messages').append(row);
      },15);
    });
    if(slow==='button'){
      send.disabled=true;box.addEventListener('input',()=>setTimeout(()=>{send.disabled=false},180));
    }
    if(${Boolean(covered)}) send.insertAdjacentHTML('afterend','<div style="position:absolute;top:0;right:0;width:60px;height:70px">Cover</div>');
    window.sends=0;
    send.addEventListener('click',()=>{window.sends++;const row=document.createElement('div');row.className='message-out';row.textContent=box.innerText;
      if(${Boolean(identified)}) row.dataset.id='true_fresh';
      const receipt=document.createElement('span');receipt.setAttribute('aria-label','${pending ? 'Pending' : 'Sent'}');row.append(receipt);
      if(slow==='tick'){receipt.setAttribute('aria-label','Pending');setTimeout(()=>receipt.setAttribute('aria-label','Sent'),1100);}
      if(${Boolean(redraw)}){
        const old=messages.firstElementChild;
        const copy=old.cloneNode(true);
        copy.querySelector('[aria-label]').setAttribute('aria-label','Sent');
        old.replaceWith(copy);
      }
      if(${Boolean(recycle)}){
        // The chat may only keep a fixed number of messages mounted.
        const wrapper=document.createElement('div');wrapper.dataset.id='latest';
        row.removeAttribute('class');row.dataset.testid='msg-container';
        const owner=document.createElement('span');owner.setAttribute('aria-label','You:');row.prepend(owner);
        receipt.setAttribute('aria-label','12:01 PM Read ');
        wrapper.append(row);messages.replaceChildren(wrapper);
      }else if(!${Boolean(noBubble)})messages.append(row);
      if(${Boolean(wrongBody)})row.append(' / LSMGO 75 MT');
      const fold=${JSON.stringify(collapsed || '')};
      if(fold){
        const full=box.innerText;
        window.submitted=full;window.expansions=0;
        row.dataset.id='true_new';
        const copy=document.createElement('div');copy.dataset.prePlainText='';
        const body=document.createElement('span');body.className='selectable-text';
        body.innerText=(fold==='different'?'OTHER ': '')+full.slice(0,700)+'…';
        const more=document.createElement('div');
        more.setAttribute('role','button');more.textContent='Read more';
        more.dataset.testid=fold==='unknown'?'other-button':'caption-read-more-button';
        if(fold==='quoted')copy.dataset.testid='quoted-message';
        more.onclick=()=>{
          window.expansions++;
          if(fold==='stuck')return;
          setTimeout(()=>{
            if(fold==='replaced')row.dataset.id='true_other';
            more.remove();
            body.innerText=fold==='changed'?full+' / LSMGO 5 MT':full;
          },10);
        };
        copy.append(body,more);row.replaceChildren(copy,receipt);
        // WhatsApp follows the newest message at the bottom of the chat.
        more.scrollIntoView({block:'nearest'});
        if(fold==='covered')more.insertAdjacentHTML('afterend','<div style="position:fixed;inset:0">Cover</div>');
      }
      box.replaceChildren();
      if(${Boolean(retyped)})box.innerText=${JSON.stringify(text)};
    });
  </script>`;
}

const content = await readFile(new URL('content.js', directory), 'utf8');
// Content polling accelerates only an unequivocal send acknowledged by ECO.
{
  const timers = [], replies = [{ ok: true, sent: true }, { ok: true, idle: true }, { ok: false, sent: true }, null];
  let ready = true, polls = 0, reports = 0, incidents = 0, now = 0, nudge;
  const current = { value: '' };
  const events = {};
  const scope = {
    whatsappPage: () => ({ screen: () => ready ? current : null, sameScreen: (a, b) => a === b }),
    performance: { now: () => now },
    window: { addEventListener: (name, fn) => { events[name] = fn; } },
    navigator: { onLine: true },
    chrome: { runtime: { id: 'synthetic', onMessage: { addListener: fn => { nudge = fn; } }, sendMessage: async ({ type, blocked }) => {
      if (type === 'report-only') { reports++; if (blocked) { incidents++; return { ok:true, reported:true }; } return {}; }
      polls++;
      const reply = replies.shift();
      if (!reply) throw new Error('Connection lost');
      return reply;
    } } },
    clearTimeout: () => { timers.length = 0; },
    setTimeout: (fn, delay) => timers.push({ fn, delay }),
  };
  runInNewContext(content, scope);
  await new Promise(resolve => setImmediate(resolve));
  for (const expected of [0, 2000, 5000, 5000]) {
    assert.equal(timers.length, 1);
    const { fn, delay } = timers.shift();
    assert.equal(delay, expected);
    if (polls === 4) ready = false;
    await fn();
  }
  assert.equal(polls, 4);
  assert.equal(timers.shift().delay, 5000);
  assert.equal(reports, 1);
  now=5000;
  await events.online();
  assert.equal(incidents,0);
  now=16000;
  await events.online();
  await events.online();
  assert.equal(incidents,1);
  assert.equal(polls,4);
  ready = true;
  scope.navigator.onLine = false;
  await events.online();
  assert.equal(polls, 4);
  scope.navigator.onLine = true;
  nudge({ type: 'check-poll' }, { id: 'other' }, () => {});
  assert.equal(polls, 4);
  nudge({ type: 'check-poll' }, { id: 'synthetic' }, () => {});
  await events.online();
  assert.equal(polls, 5);
  await events.online();
  assert.equal(polls, 6);
  assert.equal(timers.length, 1);
  console.log('PASS dispatcher · recovery on reconnect and watchdog, one poll at a time');
}

// A claim is needed to touch a stale screen. Real activity resets the idle
// window and a late keystroke invalidates any offer made before the claim.
{
  const events = {}, requests = [], ready = [];
  const current = { value: 'abandoned query' };
  let clock = 0, listener, claimed = false, interrupted = false, prepared = 0;
  const check = type => listener({ type }, { id: 'synthetic' }, result => ready.push(result.ready));
  runInNewContext(content, {
    performance: { now: () => clock },
    whatsappPage: () => ({
      screen: () => current, sameScreen: (a, b) => a === b,
      prepareScreen: expected => { prepared++; return expected === current; },
    }),
    window: { addEventListener: (name, fn) => { events[name] = fn; } },
    navigator: { onLine: true }, clearTimeout() {}, setTimeout() {},
    chrome: { runtime: { id: 'synthetic', onMessage: { addListener(fn) { listener = fn; } },
      sendMessage: async request => {
        requests.push(request);
        if (claimed && request.type === 'poll') {
          if (interrupted) events.keydown({ type: 'keydown', isTrusted: true });
          check('prepare');
          check('check-active');
          events.keydown({ type: 'keydown', isTrusted: true });
          check('check-active');
        }
        return {};
      },
    } },
  });
  await new Promise(resolve => setImmediate(resolve));
  clock = 14000;
  events.input({ type: 'input', isTrusted: true });
  await events.online();
  clock = 28999;
  await events.online();
  clock = 29000;
  await events.online();
  assert.equal(prepared, 0);
  claimed = interrupted = true;
  await events.online();
  assert.equal(prepared, 0);
  interrupted = false;
  await events.online();
  clock += 15000;
  await events.online();
  assert.deepEqual(requests.map(r => r.type), ['report-only','report-only','report-only','poll','poll','report-only','poll']);
  assert.doesNotMatch(JSON.stringify(requests), /abandoned query/);
  assert.deepEqual(ready, [false,false,false,true,true,false]);
  assert.equal(prepared, 1);
  // A single navigation gesture on an otherwise ready screen should
  // recover before ECO's 15-second offline threshold. Edits still take priority.
  claimed = false;
  clock += 15000;
  current.value = '';
  for (const type of ['pointerdown','wheel']) {
    events[type]({ type, isTrusted: true });
    clock += 4999;
    await events.online();
    clock++;
    await events.online();
    assert.deepEqual(requests.slice(-2).map(r => r.type), ['report-only','poll']);
  }
  events.input({ type:'input', isTrusted:true });
  clock += 2000;
  events.wheel({ type:'wheel', isTrusted:true });
  clock += 12999;
  await events.online();
  clock++;
  await events.online();
  assert.deepEqual(requests.slice(-2).map(r => r.type), ['report-only','poll']);
  console.log('PASS dispatcher · navigation recovers early, edits keep the full idle window');
  console.log('PASS dispatcher · stale search waits for idle and a job, typing invalidates the claim');
}

const browser = await chromium.launch({ headless: true });
try {
  const popupPage = await browser.newPage({ viewport: { width: 300, height: 360 } });
  try {
    const html = await readFile(new URL('connect.html',directory),'utf8');
    await popupPage.setContent(html.replace('<script src="connect.js"></script>',''));
    await popupPage.evaluate(() => {
      window.chrome ??= {}; window.chrome.runtime = { sendMessage: async command => {
        if (command.type === 'pause') {
          window.rejected = true;
          return { ok:false, message:'Code expired or replaced. Reconnect to ECO.' };
        }
        return { ok:true, connected:!window.rejected, paused:!window.rejected };
      }};
    });
    await popupPage.addScriptTag({content:await readFile(new URL('connect.js',directory),'utf8')});
    await popupPage.getByRole('button',{name:'RESUME'}).click({timeout:3000});
    await popupPage.getByText(/Reconnect to ECO/i).waitFor({timeout:3000});
    assert.equal(await popupPage.locator('#pause').isVisible(),false);
    assert.equal(await popupPage.getByRole('button',{name:'CONNECT',exact:true}).isVisible(),true);
    console.log('PASS dispatcher · rejected resume hides the stale pause control');
  } finally { await popupPage.close(); }
  for (const colorScheme of ['light','dark']) {
    const page = await browser.newPage({ colorScheme, viewport: { width: 320, height: 480 } });
    try {
      const html = await readFile(new URL('connect.html',directory),'utf8');
      await page.setContent(html.replace('<script src="connect.js"></script>',''));
      await page.evaluate(() => {
        window.disconnects = 0;
        window.chrome ??= {};
        window.chrome.runtime = { sendMessage: async command => {
          if (command.type === 'disconnect') window.disconnects++;
          if (command.type === 'configure') window.reconnected = true;
          const connected = !window.disconnects || window.reconnected;
          return { ok:true, connected, status:connected ? 'Online' : 'Disconnected' };
        }};
      });
      await page.addScriptTag({content:await readFile(new URL('connect.js',directory),'utf8')});
      const press = name => page.getByRole('button',{name,exact:true}).click({timeout:2000});
      await page.getByText('ONLINE',{exact:true}).waitFor({timeout:2000});
      await press('DISCONNECT');
      assert.equal(await page.evaluate(()=>document.activeElement.id),'cancel');
      await press('CANCEL');
      assert.equal(await page.evaluate(()=>window.disconnects),0);
      await press('DISCONNECT');
      await press('DISCONNECT');
      await page.getByText('DISCONNECTED',{exact:true}).waitFor({timeout:2000});
      assert.equal(await page.evaluate(()=>window.disconnects),1);
      assert.equal(await page.locator('#pause').isVisible(),false);
      await page.getByLabel('CONNECTION CODE').fill(code);
      await press('CONNECT');
      assert.equal(await page.locator('input').inputValue(),'');
      assert.equal(await page.locator('#status').innerText(),'ONLINE');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      console.log('PASS dispatcher · confirm or cancel disconnect and reconnect · ' + colorScheme);
    } finally { await page.close(); }
  }
  const view = await browser.newPage();
  try {
    await view.setContent(fakeWhatsApp({}));
    await view.addScriptTag({ content: whatsappPage });
    const checks = await view.evaluate(() => {
      const wa = whatsappPage();
      const search = document.querySelector('#search');
      const box = document.querySelector('#composer');
      box.innerText = 'Other chat draft';
      search.innerText = 'Abandoned';
      const before = wa.screen();
      search.innerText = 'New query';
      const changed = !wa.prepareScreen(before) && search.innerText === 'New query';
      search.setAttribute('aria-label', 'Search messages');
      const unknown = !wa.screen();
      search.setAttribute('aria-label', 'Search or start a new chat');
      const banner = document.createElement('div');
      banner.setAttribute('role', 'alert');
      document.querySelector('#side').append(banner);
      banner.innerText = 'Computer not connected';
      const offline = !wa.screen();
      banner.innerText = 'Not receiving notifications?';
      const tip = wa.screen();
      const overlay = document.createElement('div');
      overlay.innerText = 'Open';
      document.body.append(overlay);
      overlay.setAttribute('role', 'dialog');
      const dialog = !wa.prepareScreen(tip) && search.innerText === 'New query';
      overlay.setAttribute('role', 'menu');
      overlay.id = 'options';
      const menu = !wa.screen();
      const toggle = document.createElement('button');
      toggle.textContent = 'Menu';
      toggle.setAttribute('aria-label', 'Menu');
      toggle.setAttribute('aria-controls', 'options');
      toggle.setAttribute('aria-expanded', 'true');
      document.querySelector('#main header').append(toggle);
      toggle.onclick = () => overlay.remove();
      const field = document.createElement('input');
      overlay.append(field);
      const form = !wa.screen();
      field.remove();
      const recovered = wa.prepareScreen(wa.screen()) && !overlay.isConnected && !search.innerText.trim();
      const preserved = banner.isConnected && box.innerText === 'Other chat draft';
      const notice = document.querySelector('#callTip');
      notice.hidden = false;
      const passive = Boolean(wa.screen()) && !window.tipClicked;
      const original = [...notice.childNodes];
      notice.replaceChildren('View recent calls, or start a new one with up to 32 people.', notice.querySelector('button'));
      const recent = Boolean(wa.screen());
      notice.firstChild.textContent += ' Answer';
      const different = !wa.screen();
      notice.setAttribute('role','tooltip');
      notice.style.cssText = 'position:fixed;left:0;top:0;width:310px;height:45px';
      const covered = !wa.startSearch('Wrong tip') && !search.innerText.trim();
      notice.firstChild.textContent = 'View recent calls, or start a new one with up to 32 people.';
      notice.querySelector('button').setAttribute('aria-label','Answer');
      const callAction = !wa.startSearch('Unexpected control') && !search.innerText.trim();
      notice.querySelector('button').setAttribute('aria-label','Close');
      notice.setAttribute('role','dialog');
      notice.replaceChildren(...original);
      notice.setAttribute('aria-modal', 'true');
      const modal = !wa.screen();
      notice.removeAttribute('aria-modal');
      notice.setAttribute('role', 'alertdialog');
      const alert = !wa.screen();
      notice.setAttribute('role', 'dialog');
      notice.append(field);
      const editable = !wa.screen();
      field.remove();
      const close = notice.querySelector('button');
      close.removeAttribute('aria-label');
      const unidentified = !wa.screen();
      close.innerHTML = '<span data-icon="x"></span>';
      const iconOnly = Boolean(wa.screen());
      close.setAttribute('aria-label','Answer');
      const answer = !wa.screen();
      close.setAttribute('aria-label','Close');
      const second = close.cloneNode(true);
      notice.append(second);
      const multiple = !wa.screen();
      second.remove();
      close.remove();
      const textOnly = Boolean(wa.screen());
      const other = notice.cloneNode(true);
      other.textContent = 'Incoming voice call';
      document.body.append(other);
      const incoming = !wa.screen();
      other.remove();
      banner.innerText = 'Computer not connected';
      const stillOffline = !wa.screen();
      return { changed, unknown, offline, dialog, menu, form, recovered, preserved, passive,
        recent, different, covered, callAction, modal, alert, editable, unidentified, iconOnly, answer, multiple, textOnly, incoming, stillOffline };
    });
    for (const [name, ok] of Object.entries(checks)) assert.equal(ok, true, name);
    console.log('PASS dispatcher · clear verified search and menu only, preserve drafts, alerts and dialogs');
  } finally {
    await view.close();
  }
  for (const [label, options, expected, extra] of [
    ['calling tip already visible at idle', { callTip: 'idle' }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['recent calls tip over the search box', { callTip: 'recent', inputSearch: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['recent calls tip with a saved draft', { callTip: 'recent', dark: true, draft: 'Keep this' }, ['heartbeat','claim','review'], { sends: 0, draft: 'Keep this' }],
    ['calling tip appears on opening the group', { callTip: 'group', dark: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['calling tip and a saved draft', { callTip: 'group', draft: 'Keep this' }, ['heartbeat','claim','review'], { sends: 0, draft: 'Keep this' }],
    ['calling tip becomes an incoming call after reserve', { callTip: 'incoming' }, ['heartbeat','claim','reserve','review'], { sends: 0 }],
    ['rich editor preserves diagnostic lines', { inputSearch: true, richEditor: 'paste' }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['rich editor preserves seven enquiries', { richEditor: 'paste', bundle }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['ignored paste never gets a permit', { richEditor: 'ignore' }, ['heartbeat','claim','failed-before-send'], { sends: 0 }],
    ['flattened paste never gets a permit', { richEditor: 'flatten' }, ['heartbeat','claim','review'], { sends: 0 }],
    ['native search loses its label while filled', { inputSearch: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['covered send button', { covered: true }, ['heartbeat','claim','failed-before-send'], { sends: 0 }],
    ['exact group and fresh acknowledgement', {}, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['seven enquiries, one group message', { bundle }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['twenty enquiries behind Read more', { bundle: longBatch, collapsed: 'normal', dark: true }, ['heartbeat','claim','reserve','sent'], { sends: 1, expansions: 1 }],
    ...['changed','stuck','different','quoted','covered','unknown','pending','replaced'].map(fold => ['collapsed message · ' + fold,
      { bundle: longBatch, collapsed: fold, pending: fold === 'pending' }, ['heartbeat','claim','reserve',fold === 'pending' ? 'watch' : 'review'],
      { sends: 1, expansions: ['changed','stuck','pending','replaced'].includes(fold) ? 1 : 0 }]),
    ['shorter amendment with an earlier two-grade message', { prior: shorter+' / LSMGO 210-260 MT' }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['resend a previously sent amendment', { prior: shorter, backup: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['resend a previous message with only a time footer', { prior: shorter, plain: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['new receipt in a fixed-size chat window', { prior: shorter, recycle: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['wrong new body with an older exact tick', { prior: shorter, wrongBody: true }, ['heartbeat','claim','reserve','review'], { sends: 1 }],
    ['resend an identical batch', { bundle, prior: bundle, richEditor: 'paste' }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['old tick cannot confirm pending resend', { prior: shorter, pending: true }, ['heartbeat','claim','reserve','review'], { sends: 1 }],
    ['old tick cannot confirm missing resend', { prior: shorter, noBubble: true }, ['heartbeat','claim','reserve','review'], { sends: 1 }],
    ['redrawn old tick without a new row', { prior: shorter, priorPending: true, redraw: true, noBubble: true }, ['heartbeat','claim','reserve','review'], { sends: 1 }],
    ['old pending receipt redrawn with a tick', { prior: shorter, priorPending: true, redraw: true, pending: true }, ['heartbeat','claim','reserve','review'], { sends: 1 }],
    ['history arrives while reserving', { duringReserve: true, pending: true }, ['heartbeat','claim','reserve','review'], { sends: 1 }],
    ['same-name duplicate', { duplicate: true }, ['heartbeat','claim','duplicate'], { sends: 0 }],
    ['existing draft', { draft: 'Existing draft' }, ['heartbeat','claim','review'], { sends: 0, draft: 'Existing draft' }],
    ['matching saved draft', { draft: text }, ['heartbeat','claim','review'], { sends: 0, draft: text }],
    ['screen changed during claim', { interrupted: true }, ['heartbeat','claim','failed-before-send'], { sends: 0 }],
    ['typing after reserve', { typing: true }, ['heartbeat','claim','reserve','review'], { sends: 0 }],
    ['second tab after reserve', { secondTab: true }, ['heartbeat','claim','reserve','review'], { sends: 0 }],
    ['late tick after the old timeout', { pending:true, identified:true, late:true }, ['heartbeat','claim','reserve','sent'], { sends:1 }],
    ['quoted tick never counts', { pending:true, identified:true, quotedTick:true }, ['heartbeat','claim','reserve','watch'], { sends:1 }],
    ['clock with stable identity', { pending:true, identified:true }, ['heartbeat','claim','reserve','watch'], { sends:1 }],
    ...['same','wrong-id','wrong-body','rejected','failed'].map(recover => ['restart after click · ' + recover,
      { pending:true, identified:true, recover, dark: true },
      ['heartbeat','claim','reserve','claim','watch', ...(recover === 'same' ? ['sent'] : recover === 'failed' ? ['review'] : [])],
      { sends:1 }]),
    ['pending receipt without an identity goes to review', { pending: true }, ['heartbeat','claim','reserve','review'], { sends: 1 }],
    ...['search','open','button','tick'].map(slow => ['slow ' + slow, { slow }, ['heartbeat','claim','reserve','sent'], { sends: 1 }]),
    ['resend while earlier copy is pending', { prior: shorter, priorPending: true, dark: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['operator took over search', { changeSearch: true }, ['heartbeat','claim','failed-before-send'], { sends: 0, search: 'Another search' }],
    ['identical draft typed after click', { retyped: true }, ['heartbeat','claim','reserve','sent'], { sends: 1, draft: text }],
    ['two lost sent responses', { losses: 2 }, ['heartbeat','claim','reserve','sent','sent','sent'], { sends: 1 }],
    ['lost review response', { pending: true, losses: 1 }, ['heartbeat','claim','reserve','review','review'], { sends: 1 }],
    ['lost pre-send response', { duplicate: true, losses: 1 }, ['heartbeat','claim','duplicate','duplicate'], { sends: 0 }],
    ['reservation denied', { deny: 'reserve' }, ['heartbeat','claim','reserve','review'], { sends: 0 }],
    ['lost reservation response', { loseReserve: true }, ['heartbeat','claim','reserve','review'], { sends: 0 }],
    ['sent report refused', { deny: 'sent' }, ['heartbeat','claim','reserve','sent'], { sends: 1, unconfirmed: true }],
    ['group changes after reserve', { changed: true }, ['heartbeat','claim','reserve','review'], { sends: 0 }],
    ['concurrent polls and duplicate tabs', { concurrent: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['pending history loads before a new send', { latePending: true }, ['heartbeat','claim','reserve','sent'], { sends: 1 }],
    ['reply in progress', { reply: true }, ['heartbeat','claim','failed-before-send'], { sends: 0 }],
    ['second result arrives late', { delayedDuplicate: true }, ['heartbeat','claim','duplicate'], { sends: 0 }],
    ['expired send permit', { expires: true }, ['heartbeat','claim','reserve','review'], { sends: 0 }],
    ['paused while reserving', { pause: true }, ['heartbeat','claim','reserve','review'], { sends: 0 }],
    ['restarted worker reports only the receipt', { losses: 3, restart: true }, ['heartbeat','claim','reserve','sent','sent','sent','sent'], { sends: 1 }],
    ['expired report stops safely', { losses: 3, restart: true, stale: true }, ['heartbeat','claim','reserve','sent','sent','sent'], { sends: 1, unconfirmed: true }],
    ['server paused', { serverPaused: true }, ['heartbeat','claim'], { sends: 0 }],
    ['healthy empty queue', { idle: true }, ['heartbeat','claim'], { sends: 0 }],
    ['expired connection', { revoked: true }, ['heartbeat','claim'], { sends: 0 }],
  ]) {
    const context = await browser.newContext({ colorScheme: options.dark ? 'dark' : 'light' });
    try {
      await context.route(waUrl + '**', route => route.fulfill({ contentType: 'text/html', body: fakeWhatsApp(options) }));
      const page = await context.newPage(); await page.goto(waUrl);
      await page.addScriptTag({ content: whatsappPage });
      await page.evaluate(() => {
        window.chrome ??= {};
        window.chrome.runtime = {
          id: 'synthetic',
          onMessage: { addListener: listener => { window.deliver = listener; } },
          // Hold this page's offer open while the worker runs the claim.
          sendMessage: () => new Promise(() => {}),
        };
      });
      await page.addScriptTag({ content });
      const state = {}, actions = [], memory = {};
      let checks = 0, backupPoll, alarm, nudges = 0, badge, elapsed = 0, secondTab = false, disconnectMode;
      let listener, removeTab, loadTab, expireWake, awake = false, losses = options.losses || 0;
      const scope = {
        chrome: {
          action: { setBadgeText: async input => { badge = input.text; } },
          alarms: {
            get: async () => null, create: async (name, options) => { memory.alarm = { name, ...options }; },
            onAlarm: { addListener(fn) { alarm = fn; } },
          },
          storage: { session: {
            get: async () => memory, set: async values => Object.assign(memory, values),
            clear: async () => { for (const key in memory) delete memory[key]; },
            remove: async key => { delete memory[key]; },
          }, local: { setAccessLevel: async ({accessLevel}) => assert.equal(accessLevel, 'TRUSTED_CONTEXTS'),
          get: async () => state, set: async values => Object.assign(state, values),
          remove: async keys => { for (const key of keys) delete state[key]; } } },
          power: { requestKeepAwake(level) { assert.equal(level, 'system'); awake = true; }, releaseKeepAwake() { awake = false; } },
          tabs: { get: async () => ({ url: page.url() }),
            query: async () => secondTab ? [{ id: 10 }, { id: 12 }] : [{ id: 10 }],
            sendMessage: async (id, input, opts) => {
              assert.equal(id, 10);
              if ((options.idle || options.backup) && opts.documentId) assert.equal(opts.documentId,'leased-tab');
              else assert.equal(opts.frameId, 0);
              if (input.type === 'check-poll') { nudges++; return; }
              if (input.type === 'prepare' && options.interrupted) await page.keyboard.press('Escape');
              if (input.type === 'check-active' && options.typing && actions.includes('reserve')) {
                await page.mouse.click(10, 10);
              }
              if (input.step === 'acknowledged') {
                checks++;
                if (options.recover && checks === 2) throw new Error('Lost tab');
                if (options.late && checks === 13) await page.locator('[data-id="true_fresh"] span').evaluate(el => el.setAttribute('data-icon','msg-check'));
                if (options.quotedTick && checks === 1) await page.locator('[data-id="true_fresh"]').evaluate(el =>
                  el.insertAdjacentHTML('beforeend','<div data-testid="quoted-message"><span data-icon="msg-check"></span></div>'));
              }
              assert.doesNotMatch(JSON.stringify(input), /example-claim|example-job|a{43}/);
              return page.evaluate(input => new Promise(resolve => window.deliver(input, { id: 'synthetic' }, resolve)),input);
            },
            onRemoved: { addListener(fn) { removeTab = fn; } },
            onUpdated: { addListener(fn) { loadTab = fn; } } },
          runtime: { getURL: () => chromeUrl, onMessage: { addListener(callback) { listener = callback; } } } },
        fetch: async (url, request) => {
          assert.equal(url, 'https://eco.fcuno.com/api/enquiries/dispatcher');
          assert.equal(request.credentials, 'omit');
          assert.equal(request.headers.Authorization, 'Bearer '+code);
          const input = JSON.parse(request.body);
          actions.push(input.action);
          if (input.action === 'blocked') {
            assert.deepEqual(input,{action:'blocked'});
            return {ok:true,json:async()=>({accepted:true})};
          }
          if (input.action === 'disconnect') {
            assert.deepEqual(input, { action:'disconnect' });
            assert.equal((await invoke({type:'disconnect'},popup)).ok,false);
            await invoke({type:'poll'},whatsapp);
            if (disconnectMode === 'lost') throw new Error('Lost disconnect response');
            if (disconnectMode === 'busy') return { ok:true, json:async()=>({accepted:false}) };
            if (disconnectMode === 'expired') return { ok:false, status:401 };
          }
          if (input.action === 'reserve' && options.concurrent) {
            assert.equal((await invoke({type:'disconnect'},popup)).ok,false);
            assert.equal(state.token,code);
          }
          if (input.action === 'watch') return { ok:true, json:async()=>({accepted:options.recover!=='rejected',groupName:group}) };
          if (input.action === 'claim' && (options.serverPaused || options.idle || (options.recover && checks>0)))
            return { ok: true, json: async () => ({job:null, paused: Boolean(options.serverPaused)}) };
          if (options.revoked && input.action === 'claim') return { ok: false, status: 401 };
          if (input.action === 'reserve' && options.duringReserve) {
            await page.locator('#messages').evaluate((list, value) => {
              const row = document.createElement('div');
              row.className = 'message-out';
              row.innerText = value;
              row.insertAdjacentHTML('beforeend','<span aria-label="Sent"></span>');
              list.append(row);
            },text);
          }
          if (input.action === 'reserve' && options.expires) elapsed = 10000;
          if (input.action === 'reserve' && options.callTip === 'incoming') {
            await page.locator('#callTip').evaluate(tip => tip.innerText = 'Incoming video call');
          }
          if (input.action === 'reserve' && options.secondTab) secondTab = true;
          if (input.action === 'reserve' && options.pause) state.paused = true;
          if (options.deny === input.action) return { ok: true, json: async () => ({ accepted: false }) };
          if (input.action === 'reserve' && options.loseReserve) throw new Error('Lost reservation');
          if (input.action === 'reserve' && options.changed) await page.locator('#composer').evaluate(box => box.setAttribute('aria-label','Other group'));
          if (['sent','review','failed-before-send','duplicate'].includes(input.action) && losses-- > 0) throw new Error('Lost response');
          return { ok: true, json: async () => input.action === 'claim' ? { job: { ...job, message: options.bundle || (options.prior ? shorter : text) } } :
            input.action === 'reserve' ? { accepted: true, sendWindowMs: 10000 } : { accepted: true } };
        },
        setTimeout: (fn, ms) => { if ((options.idle || options.backup) && ms === 2500) { backupPoll = fn; return; } if (ms === 25000) { expireWake = fn; return; } return setTimeout(fn, Math.max(35,ms/12)); },
        clearTimeout, AbortSignal, JSON, URL, crypto, TextEncoder, performance: { now: () => performance.now() + elapsed },
      };
      runInNewContext(background, scope);
      const invoke = (input, sender) => new Promise(resolve => listener(input, sender, resolve));
      const popup = { url: chromeUrl }, whatsapp = { url: waUrl, tab: { id: 10 }, frameId: 0, documentId: options.idle || options.backup ? 'leased-tab' : undefined };
      assert.equal((await invoke({ type: 'state' }, whatsapp)).ok, false);
      assert.equal((await invoke({ type: 'poll' }, { ...whatsapp, url: 'https://example.test/' })).ok, false);
      const checkAlarm = async () => { alarm({ name: 'check-dispatcher' }); await new Promise(resolve => setImmediate(resolve)); };
      assert.equal(memory.alarm.periodInMinutes, 0.5);
      assert.equal((await invoke({ type: 'configure', code }, popup)).ok, true);
      const waiting = await invoke({ type: 'state' }, popup);
      assert.equal(waiting.status, 'Offline');
      assert.match(waiting.lastIssue, /Waiting/);
      await checkAlarm();
      assert.equal(nudges, 1);
      assert.equal((await invoke({ type: 'pause', paused: true }, popup)).ok, true);
      await invoke({ type: 'poll' }, whatsapp);
      await checkAlarm();
      assert.equal(nudges, 1);
      assert.deepEqual(actions, ['heartbeat','pause']);
      assert.equal(awake, false);
      assert.equal((await invoke({ type: 'pause', paused: false }, popup)).ok, true);
      assert.deepEqual(actions.splice(0, 2), ['heartbeat','pause']);
      assert.deepEqual(actions, ['heartbeat']);
      if (options.concurrent) {
        secondTab = true;
        await invoke({ type: 'poll' }, whatsapp);
        assert.equal(badge, '!');
        assert.match((await invoke({ type: 'state' }, popup)).lastIssue, /one dedicated/);
        secondTab = false;
      }
      await invoke({ type: 'report-only' }, whatsapp);
      assert.deepEqual(actions, ['heartbeat']);
      if (options.concurrent) {
        const blocked = await invoke({type:'report-only',blocked:true},whatsapp);
        assert.equal(blocked.reported,true);
        assert.equal(actions.pop(),'blocked');
        assert.deepEqual(actions,['heartbeat']);
      }
      const first = invoke({ type: 'poll' }, whatsapp);
      if (options.concurrent) await invoke({ type: 'poll' }, { ...whatsapp, tab: { id: 12 } });
      let result = await first;
      secondTab = false;
      if (options.recover) {
        assert.equal(await page.evaluate(() => window.sends),1);
        assert.equal(state.proofs.length,1);
        assert.doesNotMatch(JSON.stringify(state.proofs), /Test Group|Synthetic report/);
        state.proofs[0].next = 0;
        assert.equal((await invoke({type:'disconnect'},popup)).ok,false);
        // Reload the document and worker. Only trusted local storage survives.
        await page.reload();
        await page.addScriptTag({ content:whatsappPage });
        await page.evaluate(({message,kind})=>{
          window.chrome ??= {};
          window.chrome.runtime = { id:'synthetic', onMessage:{addListener:fn=>{window.deliver=fn;}},sendMessage:()=>new Promise(()=>{}) };
          const row=document.createElement('div');
          row.className='message-out';
          row.dataset.id=kind==='wrong-id'?'true_impostor':'true_fresh';
          row.innerText=kind==='wrong-body'?message+' EXTRA':message;
          const icon=document.createElement('span');
          icon.dataset.icon=kind==='failed'?'msg-error':'msg-dblcheck';
          row.append(icon);
          document.querySelector('#messages').append(row);
        },{message:text,kind:options.recover});
        await page.addScriptTag({content});
        for (const key of Object.keys(memory)) delete memory[key];
        runInNewContext(background,{ ...scope });
        result = await invoke({type:'poll'},whatsapp);
        assert.deepEqual(actions,expected);
        assert.equal(Boolean(result.sent),options.recover==='same');
        assert.equal(state.proofs.length,['wrong-id','wrong-body'].includes(options.recover)?1:0);
        assert.equal(await page.evaluate(()=>window.sends),0);
        assert.equal(await page.locator('#composer').innerText(),'');
        console.log('PASS dispatcher · ' + label);
        continue;
      }
      if (options.restart) {
        assert.equal(result.ok, false);
        assert.equal(memory.receipt.action, 'sent');
        assert.deepEqual(Object.keys(memory.receipt).sort(), ['action','claimToken','expires','id']);
        assert.match((await invoke({ type: 'state' }, popup)).status, /Updating ECO/);
        assert.equal((await invoke({ type: 'disconnect' }, popup)).ok, false);
        assert.equal(memory.receipt.action, 'sent');
        if (options.stale) memory.receipt.expires = Date.now() - 1;
        else {
          delete memory.receipt;
          assert.equal(state.sentProof.action, 'sent');
        }
        // A fresh worker shares only extension storage with the interrupted worker.
        runInNewContext(background, { ...scope });
        result = await invoke({ type: 'report-only' }, whatsapp);
      }
      assert.deepEqual(actions, expected, JSON.stringify(result));
      if (options.backup) {
        // A throttled tab must be nudged after both a send and a blocked screen.
        assert.equal(typeof backupPoll, 'function');
        backupPoll();
        assert.equal(nudges, 2);
        backupPoll = undefined;
        await invoke({type:'report-only'},whatsapp);
        assert.equal(typeof backupPoll, 'function');
        assert.deepEqual(actions,expected);
      }
      if (options.idle || options.serverPaused) {
        const info = await invoke({ type: 'state' }, popup);
        if (options.idle) {
          assert.equal(result.idle,true);
          backupPoll();
          assert.equal(nudges,2);
          assert.equal(info.status,'Online');
          secondTab = true;
          assert.equal((await invoke({ type:'state' }, popup)).status, 'Offline');
          secondTab = false;
          memory.lastPoll -= 16000;
          assert.equal((await invoke({ type:'state' }, popup)).status, 'Offline');
        } else {
          assert.equal(info.paused,true);
          await invoke({type:'poll'},whatsapp);
          assert.deepEqual(actions,expected);
        }
        assert.equal((await invoke({type:'disconnect'},whatsapp)).ok,false);
        if (options.idle) {
          disconnectMode='busy';
          assert.equal((await invoke({type:'disconnect'},popup)).ok,false);
          assert.equal(state.token,code);
          assert.equal(state.paused,false);
          assert.equal(awake,true);
          disconnectMode='lost';
          assert.equal((await invoke({type:'disconnect'},popup)).ok,false);
          assert.equal(state.paused,true);
          assert.equal(awake,false);
          assert.match((await invoke({type:'state'},popup)).lastIssue,/unconfirmed/);
          await invoke({type:'poll'},whatsapp);
          assert.deepEqual(actions.splice(-2),['disconnect','disconnect']);
          disconnectMode='expired';
        }
        const disconnected = await invoke({type:'disconnect'},popup);
        assert.equal(disconnected.status,'Disconnected');
        assert.equal(disconnected.connected,false);
        assert.equal(awake,false);
        assert.equal(state.token,undefined);
        assert.equal(badge,'');
        assert.equal(memory.lastPoll,undefined);
        await invoke({type:'poll'},whatsapp);
        await checkAlarm();
        assert.deepEqual(actions,[...expected,'disconnect']);
        assert.equal(await page.evaluate(() => window.sends),0);
        console.log('PASS dispatcher · ' + label);
        continue;
      }
      if (options.revoked) {
        assert.equal(result.ok, false);
        assert.equal(badge, '!');
        assert.equal(awake, false);
        const rejected = await invoke({ type:'state' }, popup);
        assert.equal(rejected.connected,false);
        assert.equal(rejected.status,'Disconnected');
        assert.match(rejected.lastIssue,/Reconnect/);
        await invoke({ type:'poll' }, whatsapp);
        assert.deepEqual(actions,expected);
        assert.equal(await page.evaluate(() => window.sends), 0);
        console.log('PASS dispatcher · ' + label);
        continue;
      }
      if (options.callTip) {
        assert.equal(await page.locator('#callTip').isVisible(), true);
        assert.equal(await page.evaluate(() => window.tipClicked), undefined);
      }
      assert.equal(badge, result.sent ? '' : '!');
      await checkAlarm();
      assert.equal(nudges, options.backup ? 2 : 1);
      const health = await invoke({ type: 'state' }, popup);
      assert.equal(memory.receipt, undefined);
      assert.doesNotMatch(JSON.stringify([health, memory]), /example-claim|example-job|Test Group|Synthetic report|a{43}/);
      if (result.sent) assert.equal(health.status, 'Online');
      if (options.late) assert.equal(checks,13);
      if ((options.pending && !options.late) || options.noBubble) assert.match(health.lastIssue, /No tick/);
      if (extra.unconfirmed) assert.match(health.lastIssue, /unconfirmed/);
      memory.lastPoll -= 25000;
      await checkAlarm();
      assert.equal(nudges, options.pause ? 1 : options.backup ? 3 : 2);
      assert.equal(badge, '!');
      assert.equal(result.sent === true, !extra.unconfirmed && expected.at(-1) === 'sent');
      if (options.restart) expireWake();
      assert.equal(awake, !options.restart);
      removeTab(11); loadTab(10, { status: 'complete' });
      assert.equal(awake, !options.restart);
      if (options.duplicate) removeTab(10);
      else if (options.draft) loadTab(10, { status: 'loading' });
      else if (options.pending) expireWake();
      else await invoke({ type: 'pause', paused: true }, popup);
      assert.equal(awake, false);
      assert.equal(await page.evaluate(() => window.sends), extra.sends);
      if (options.covered || options.richEditor === 'ignore') assert.equal((await page.locator('#composer').innerText()).trim(),'');
      if (options.richEditor === 'paste') assert.equal(await page.locator('#messages .message-out').last().textContent(),options.bundle || text);
      if (options.collapsed) {
        assert.equal(await page.evaluate(() => window.expansions), extra.expansions);
        assert.deepEqual((await page.evaluate(() => window.submitted)).split(/\n+/), options.bundle.split(/\n+/));
      } else if (options.bundle) assert.deepEqual((await page.locator('#messages .message-out').last().textContent()).split(/\n+/), options.bundle.split(/\n+/));
      assert.equal(await page.locator('#search').evaluate(el => (el.value ?? el.innerText).trim()), extra.search || '');
      if (extra.draft) assert.equal(await page.locator('#composer').innerText(), extra.draft);
      console.log('PASS dispatcher · ' + label);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
