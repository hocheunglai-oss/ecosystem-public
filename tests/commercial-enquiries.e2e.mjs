import { backToList, mobileNew, actionsFor, expandEnquiry } from './fixtures/mobile-enquiry.mjs';
import { openDesktopControl } from './fixtures/desktop-controls.mjs';
import { activateTestWorkspace } from './fixtures/test-workspace.mjs';
import { invalidateFixtureAuthority } from './fixtures/authority-transition.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, webkit, expect } from '@playwright/test';
import { installStagingCookies } from './fixtures/protection-cookies.mjs';
const base = process.env.ECO_COMMERCIAL_UI_ORIGIN || 'http://127.0.0.1:4396';
const out = resolve(process.env.ECO_COMMERCIAL_UI_OUTPUT || 'output/commercial-enquiries-ui');
const owner = { capabilities: { appearancePreview: true, testWorkspace: true }, id:'10000000-0000-4000-8000-000000000001',email:'owner@example.test',displayName:'SAMPLE TRADER',officeId:'HONG KONG',officeName:'HONG KONG',isAdmin:true,isSpcTrader:true,isManager:false,isActive:true,activated:true,passwordChangeSuggested:false,revision:1 };
const other = { ...owner, capabilities: undefined, id:'10000000-0000-4000-8000-000000000002',email:'other@example.test',displayName:'OTHER TRADER',isAdmin:false,isSpcTrader:false };
const longVessel='ECO QUEUE 2284799DBE84D35460316D6A4FF11566592A800EE9B79056112565ADB6E0B8357780 DRAFT';
const reviewedVessel=longVessel.replace('DRAFT','CONFIRMED');
const otherVessel=longVessel.replace('DRAFT','OTHER QUEUED VESSEL');
const raw = `Sent: 23 October 2026 12:57\nNAME (IMO NO.): SHARED FIXTURE IMO: 9319466\nPORT: SINGAPORE\nETA\n25 OCT 2026\nVLSFO: 450 MT\nRMK 180 CST\nLSMGO: 40 CBM\nRemarks: SUPPLY RATE LIMIT 150 CBM / HR; COQ REQUIRED`;
const receipt = { id:'20000000-0000-4000-8000-000000000001',providerMessageId:'synthetic-provider-id',channel:'whatsapp',owner:owner.id,sender:'Fixture Sender',rawText:raw,receivedAt:'2026-10-20T04:00:00Z',read:true,dismissed:false };
const generation = '30000000-0000-4000-8000-000000000001';
const sg = { id:'port-singapore',countryCode:'SG',countryName:'Singapore',portName:'Singapore' };
const spcGroups={private:'Sample personal enquiries',msc:'Sample shipping group'};
const results=[];
await mkdir(out,{recursive:true});
function summary(item) { const {source,reviewed,...row}=item; return row; }
async function fixture(context, records=new Map(), operations=new Map()) {
  const state={user:owner,records,operations,calls:[],writes:[],failNext:false,conflictNext:false,hold:null,holdDetail:null};
  await context.route('**/api/**',async route=>{
    const req=route.request(),url=new URL(req.url()),body=req.method()==='POST'?req.postDataJSON():null;
    if(url.pathname==='/api/admin/lost-reasons')return route.fulfill({json:{revision:1,reasons:[{id:'buyer-5',label:'NOT TIMELY OFFERED',active:true}]}});
    if(url.pathname==='/api/access/session')return route.fulfill(state.user?{json:{user:state.user}}:{status:401,json:{message:'Sign in required.'}});
    if(url.pathname==='/api/enquiries/test-policy')return route.fulfill({json:{enabled:true,generation}});
    if(url.pathname==='/api/parser/fix') {
      assert.equal(body.dataMode, 'live');
      assert.equal(body.current.portText, '', 'Unselected port should be eligible for a source-backed correction');
      return route.fulfill({json:{requestId:body.requestId,sourceRevision:body.sourceRevision,sourceHash:'a'.repeat(64),
        parserVersion:body.parserVersion,model:'synthetic-ui-model',warnings:[],suggestions:state.suggestions}});
    }
    if (url.pathname.startsWith('/api/profile-tabs/')) {
      const target = { kind: url.searchParams.get('kind'), id: url.searchParams.get('id') };
      const tabs = target.kind === 'port' && target.id === sg.id
        ? [{ id: 'a0000000-0000-4000-8000-000000000001', title: 'Private note', visibility: 'private', content: 'Sample note' }] : [];
      return route.fulfill({ json: { target, shared: { revision: 0, tabs: [] }, private: { revision: tabs.length, tabs } } });
    }
    if(url.pathname==='/api/enquiries/inbox') {
      const link=[...records.values()].find(item=>item.source.inboxId===receipt.id&&item.ownerId===state.user?.id);
      return route.fulfill({json:{items:state.user?.id===owner.id?[{...receipt,...(link?{enquiryId:link.id}:{})}]:[],nextCursor:null,unreadCount:0}});
    }
    if(url.pathname==='/api/enquiries/records') {
      assert.equal(req.headers()['x-eco-data-mode'],'live');state.calls.push(url.search);
      if(!state.user)return route.fulfill({status:403,json:{message:'Sign in required.'}});
      if (body?.action === 'vessel-history') {
        assert.equal(req.headers()['x-eco-request'],'1');
        assert.deepEqual(Object.keys(body).sort(),['action','dataMode','imo','products','vessel']);
        if (body.imo !== '9319466') return route.fulfill({json:[]});
        return route.fulfill({json:[
          ...(body.products[0]?.quantityText === '450' ? [{label:'DUP-EXACT',value:'TEST TRADER A'}] : []),
          {label:'DUP-PARTIAL',value:'TEST TRADER B'},
          {label:'Stemmed',date:'2026-10-05',value:'SUPPLIER A · SUPPLIER B',nameOnly:false},
          {label:'Stemmed',date:'2025-10-10',value:'SUPPLIER C',nameOnly:true},
          {label:'Lost',date:'2026-10-06',value:'NOT TIMELY OFFERED'},
        ]});
      }
      if(body) {
        state.writes.push(structuredClone(body));assert.equal(req.headers()['x-eco-request'],'1');assert.equal(body.dataMode,'live');
        let response=operations.get(body.requestId);
        if(!response) {
          const prior=records.get(body.id);
          if(state.conflictNext){state.conflictNext=false;prior.revision++;prior.reviewed.formattedText=prior.reviewed.formattedText.replace(prior.vessel,reviewedVessel);prior.reviewed.vessel=reviewedVessel;prior.vessel=reviewedVessel;}
          if((prior?.revision??0)!==body.expectedRevision)return route.fulfill({status:409,json:{message:'Enquiry changed. Load the latest revision.'}});
          if (body.action === 'alert-dispatch') {
            assert.equal(prior.ownerId, state.user.id);
            assert.equal(prior.queue.delivery, 'failed_before_send');
            prior.queue.alert={email:'pending',whatsapp:'pending',automatic:false};
            return route.fulfill({json:{state:'pending',whatsapp:'pending',phone:'+12025550100'}});
          }
          if (body.action === 'retry-delivery' || body.action === 'resend-unconfirmed') {
            assert.equal(prior.ownerId, state.user.id);
            const review = body.action === 'resend-unconfirmed';
            assert.equal(prior.queue.delivery, review ? 'manual_review' : 'failed_before_send');
            const item = { ...prior, revision: prior.revision + 1, queue: { ...prior.queue, delivery: 'queued' } };
            records.set(item.id, item);
            return route.fulfill({ json: { requestId: body.requestId, item } });
          }
          if (['cancel','lost','postpone'].includes(body.action)) {
            const item={...prior,revision:prior.revision+1,outcome:{cancel:'cancelled',lost:'lost',postpone:'postponed'}[body.action],
              ...(body.lostReason?{lostReason:body.lostReason}:{})};
            records.set(item.id,item);
            return route.fulfill({json:{requestId:body.requestId,item}});
          }
          const duplicate=[...records.values()].find(item=>body.source.inboxId&&item.source.inboxId===body.source.inboxId&&item.id!==body.id);
          if(duplicate)return route.fulfill({status:409,json:{message:'Receipt already saved.'}});
          if(prior)assert.deepEqual(body.source,prior.source,'Source must remain immutable');
          const stamp='2026-10-20T05:00:00Z';
          const confirmed=body.action!=='save';
          const item={id:body.id,reference:prior?.reference??'ECO-0001',ownerId:state.user.id,ownerName:state.user.displayName,
            revision:body.expectedRevision+1,status:confirmed?'confirmed':'draft',source:body.source,workingText:body.workingText,reviewed:body.reviewed,
            vessel:body.reviewed.vessel,imo:body.reviewed.imo,eta:body.reviewed.eta,products:body.reviewed.products,port:body.reviewed.portId===sg.id?sg:null,
            queue:confirmed&&body.reviewed.portId===sg.id?{status:'awaiting_connection',queuedAt:stamp,
              spcDestination:body.spcDestination??prior?.queue?.spcDestination}:null,
            batchId:prior?.batchId,batchPosition:prior?.batchPosition,batchSize:prior?.batchSize,
            createdAt:prior?.createdAt??stamp,updatedAt:stamp,confirmedAt:confirmed?stamp:null};
          records.set(item.id,structuredClone(item));response={requestId:body.requestId,item:structuredClone(item)};operations.set(body.requestId,response);
        }
        if(state.failNext){state.failNext=false;return route.abort('failed');}
        return route.fulfill({json:response});
      }
      let response;
      if(url.searchParams.has('id')) {
        const item=records.get(url.searchParams.get('id'));
        if(item?.ownerId!==state.user.id)return route.fulfill({status:404,json:{message:'Enquiry not found.'}});
        response={item:structuredClone(item)};
        if(state.holdDetail){const hold=state.holdDetail;state.holdDetail=null;await hold();}
      } else if(url.searchParams.has('inboxId')) {
        response={item:structuredClone([...records.values()].find(item=>item.ownerId===state.user.id&&item.source.inboxId===url.searchParams.get('inboxId'))??null)};
      } else {
        const scope=url.searchParams.get('scope');
        const visible=[...records.values()].filter(item=>item.ownerId===state.user.id);
        if(scope==='lost-records') {
          const items=[...records.values()].filter(item=>item.status==='confirmed'&&item.outcome==='lost')
            .map(item=>{const {workingText,...fields}=summary(item);return {...fields,queue:null};});
          response={items,nextCursor:null};
        } else response={items:visible.filter(item=>scope==='lost'?item.outcome==='lost':!['lost','cancelled'].includes(item.outcome)).map(summary),nextCursor:null};
      }
      if(state.spcGroups && url.searchParams.get('scope')==='workbench')response.spcGroups=state.spcGroups;
      if(state.hold){const hold=state.hold;state.hold=null;await hold();}
      return route.fulfill({json:response}).catch(()=>{});
    }
    if(url.pathname.startsWith('/api/access/'))return route.fulfill({json:{requests:[],users:[state.user],offices:[{id:'HONG KONG',name:'HONG KONG'}]}});
    return route.fulfill({json:{count:0,items:[],nextCursor:null,page:1,pageSize:100,total:0,periodStart:'2026-10-14T00:00:00Z',periodEnd:'2026-10-21T00:00:00Z',timeZone:'Asia/Hong_Kong',source:'shared-feedback'}});
  });
  return state;
}
async function openEnquiry(page){
  const nav=page.getByRole('navigation',{name:'Workspace navigation'}),group=nav.getByRole('button',{name:'Trading',exact:true});
  if(await group.getAttribute('aria-expanded')!=='true')await group.click();
  await nav.getByRole('button',{name:'Enquiries',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Enquiries',exact:true});await expect(dialog).toBeVisible();return dialog;
}
async function checkMobileCopy(dialog) {
  const page = dialog.page();
  const copy = dialog.getByRole('button', {name:'Copy standard format'});
  const result = dialog.locator('.center-format-heading [role=status]');
  const preview = dialog.getByLabel('Standard format', {exact:true});
  // Isolate the OS clipboard and exercise both browser paths directly from a tap.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{
      writeText: async text => { window.copiedText = text; }
    }});
    document.execCommand = command => {
      const field = document.activeElement;
      if (command !== 'copy' || !field.closest('dialog[open]')) return false;
      window.selectedText = field.value.slice(field.selectionStart, field.selectionEnd);
      return true;
    };
  });
  try {
    await copy.tap();
    await expect(result).toHaveText('Copied.');
    const expected = await page.evaluate(() => window.copiedText);
    assert.equal(expected, await preview.inputValue());
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('Denied'); }; });
    await copy.tap();
    await expect.poll(() => page.evaluate(() => window.selectedText)).toBe(expected);
    await expect(dialog.locator('.center-format-heading textarea')).toHaveCount(0);
    await page.evaluate(() => { document.execCommand = () => false; });
    await copy.tap();
    await expect(result).toHaveText('Copy unavailable.');
    await expect(preview).toHaveJSProperty('readOnly', true);
  } finally {
    await page.evaluate(() => { delete navigator.clipboard; delete document.execCommand; });
  }
}
async function checkEnquiryTabs(dialog) {
  const mobile = dialog.page().viewportSize().width <= 760;
  const tabs = dialog.getByRole('tablist', { name: 'Enquiries', exact: true });
  const ports = tabs.getByRole('tab', { name: 'Ports & Suppliers', exact: true });
  if (mobile) {
    await expect(dialog.locator('.enquiry-fuels')).toHaveCSS('border-bottom-style', 'solid');
    await expect(dialog.locator('.phone-header summary')).toHaveCount(0);
    await expect(tabs.getByRole('tab')).toHaveCount(3);
    await expect(tabs).toBeInViewport({ratio:1});
  }
  const positions = () => tabs.getByRole('tab').evaluateAll(buttons =>
    buttons.map(button => [button.offsetLeft, button.offsetTop, button.offsetWidth, button.offsetHeight]));
  const expected = await positions();
  for (const name of ['Ports & Suppliers', 'Buyers and Credit', 'Enquiries']) {
    await tabs.getByRole('tab', { name, exact: true }).click();
    const panel = dialog.getByRole('tabpanel', { name, exact: true });
    await expect(panel).toBeVisible();
    if (mobile) {
      await expect(dialog.getByRole('button', {name: /^(Shrink|Expand) window$/})).toHaveCount(0);
      await expect(dialog.locator('.center-sidebar')).toBeHidden();
      await expect(dialog.getByRole('button', {name:'Back to enquiries'})).toBeInViewport();
    }
    if (name === 'Ports & Suppliers') {
      await expect(panel).toContainText(/Singapore/i);
      await expect(dialog.locator('.center-sidebar')).toBeHidden();
      assert.equal((await panel.boundingBox()).width, (await dialog.locator('.enquiry-center').boundingBox()).width,
        'The port profile still spans the full workspace');
      const page = dialog.page(), original = page.viewportSize();
      if (original.width < 760) {
        await page.setViewportSize({ width: original.width, height: original.width === 320 ? 568 : 640 });
        await expect(panel.locator('.attachments-trigger, .profile-tabs-manage')).toHaveCount(0);
        await expect(panel.getByRole('button', {name: /^EDIT$/i})).toHaveCount(0);
        const strip = panel.locator('.profile-tabs-bar'), content = panel.locator('.knowledge-content');
        await expect(content).toBeVisible();
        await expect(strip.getByRole('tab').first()).toContainText(/Private note/i);
        await expect(strip.getByRole('tab', { selected: true })).toBeInViewport({ ratio: .99 });
        const frame = await dialog.boundingBox();
        assert.ok((await tabs.boundingBox()).height <= 60 && (await strip.boundingBox()).height <= 64,
          'Section tabs and profile tools each use one row');
        assert.ok(frame.y + frame.height - (await content.boundingBox()).y >= frame.height / 3,
          'Port details are readable on a short phone before scrolling');
        assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'No sideways workspace scroll');
        await expect(dialog.getByRole('switch', { name: 'Dark mode' })).toHaveCount(0);
        await panel.evaluate(node => node.scrollTop = node.scrollHeight);
        await expect(tabs).toBeInViewport({ratio:1});
        await expect(dialog.getByRole('button', { name: 'Close workspace' })).toBeInViewport();
        await expect(dialog.getByRole('button', { name: 'Feedback for ecosystem' })).toHaveCount(0);
        await page.setViewportSize(original);
      }
    }
    assert.deepEqual(await positions(), expected, `The enquiry tabs moved on ${name}`);
  }
  if (mobile) {
    await expect(dialog.getByLabel('Raw enquiry',{exact:true})).toHaveValue(raw);
    await ports.click();
    await backToList(dialog);
    await expect(tabs).toHaveCount(0);
    await expect(dialog.locator('.center-incoming-row.is-selected')).toHaveCount(0);
    await expect(dialog.locator('#center-panel-Intelligence')).toHaveText('Select a port in Enquiries.');
    const incoming = await dialog.locator('.center-queue-new').boundingBox();
    const sent = await dialog.locator('.center-queue-confirmed').first().boundingBox();
    assert.ok(incoming.y < sent.y);
  }
}
async function exercisePagedReports(page, shot) {
  const stamp = '2026-12-18T02:00:00Z';
  function row(n, lost = false) {
    return {
      id: '50000000-0000-4000-8000-' + String(1001+n).padStart(12, '0'),
      reference: 'ECO-' + (10000000+n), revision: 1, status: 'confirmed', ownerId: owner.id,
      ownerName: owner.displayName, vessel: 'TEST VESSEL ' + n, imo: '9319466', eta: '22 DEC',
      products: [{ grade:'VLSFO', quantityText:'300' }], port: sg, createdAt: stamp, confirmedAt: stamp, updatedAt: stamp,
      ...(lost ? { queue:null, lostReason:'NOT TIMELY OFFERED', outcome:'lost' }
        : { queue: { status:'awaiting_connection', queuedAt:stamp, delivery:n===1 || n===26 ? 'queued' : 'sent' } }),
    };
  }
  const routePattern = '**/api/enquiries/records?**';
  const polls = [];
  let changed = false, failSecondPage = false;
  const routePages = async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('id') === row(1).id) {
      const item = row(1);
      return route.fulfill({json:{item:{ ...item,source:{rawText:raw,inboxId:null},
        reviewed:{...item,portId:sg.id,remarks:'',formattedText:'TEST VESSEL 1',rmk:false,viscosity:[],warnings:[]} }}});
    }
    if (!params.has('scope')) return route.fallback();
    const lost = params.get('scope') === 'lost-records';
    let items = Array.from({length:51}, (_,i) => row(i+1,lost));
    if (changed) {
      items.unshift(row(52,lost));
      items.splice(7,1);
      items[30].vessel = 'TEST VESSEL UPDATED';
      if (!lost) {
        items.find(item=>item.id===row(1).id).queue.delivery='sent';
        items.find(item=>item.id===row(26).id).queue.delivery='failed_before_send';
      }
      if (failSecondPage && params.has('cursor')) {
        return route.fulfill({status:503,json:{message:'Refresh interrupted'}});
      }
    }
    if (params.has('ids')) {
      const ids = params.get('ids').split(',');
      polls.push(ids);
      items = items.filter(item=>ids.includes(item.id));
      for (const item of items) item.queue.delivery = item.id === row(1).id ? 'sent' : 'failed_before_send';
    }
    if (params.has('search')) items = items.filter(item=>item.vessel.includes(params.get('search').toUpperCase()));
    const start = Number(params.get('cursor'));
    return route.fulfill({json:{items:items.slice(start,start+25),nextCursor:items.length>start+25 ? String(start+25) : null}});
  };
  await page.route(routePattern,routePages);
  try {
    await page.goto(base,{waitUntil:'domcontentloaded'});
    const dialog=await openEnquiry(page);
    const card=n=>dialog.locator('[data-commercial-id="'+row(n).id+'"]');
    await expect(card(1)).toHaveAttribute('data-delivery','queued');
    await dialog.getByRole('button',{name:'Load more',exact:true}).click();
    await expect(card(26)).toHaveAttribute('data-delivery','queued');
    await card(1).getByRole('button',{name:'Open TEST VESSEL 1',exact:true}).click();
    await expect(dialog.getByText('Queued for WhatsApp',{exact:true}).last()).toBeVisible();
    await expect(card(1)).toHaveAttribute('data-delivery','sent',{timeout:15000});
    await expect(dialog.getByText('Sent to WhatsApp',{exact:true})).toBeVisible();
    await expect(card(26).getByRole('button',{name:'RESEND'})).toBeVisible();
    assert.deepEqual(polls,[[row(1).id,row(26).id]]);
    await expect(dialog.locator('[data-commercial-id]')).toHaveCount(50);
    await shot('delivery-refresh');
    // A change in another session must refresh both pages without folding the list.
    changed=true;
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await expect(card(52)).toBeVisible();
    await expect(card(7)).toHaveCount(0);
    await expect(card(31)).toContainText('TEST VESSEL UPDATED');
    await expect(dialog.locator('[data-commercial-id]')).toHaveCount(50);
    await dialog.getByRole('button',{name:'Load more',exact:true}).click();
    await expect(card(51)).toBeVisible();
    changed=false;
    await dialog.getByRole('button',{name:'Close workspace',exact:true}).click();
    const nav=page.getByRole('navigation',{name:'Workspace navigation'});
    const trading=nav.getByRole('button',{name:'Trading',exact:true});
    if(await trading.getAttribute('aria-expanded')!=='true')await trading.click();
    await nav.getByRole('button',{name:'Lost Records',exact:true}).click();
    const lost=page.getByRole('dialog',{name:'Lost Records',exact:true});
    await expect(lost.locator('[data-record-id]')).toHaveCount(25);
    const search=lost.locator('.record-sheet input:visible').first();
    await search.fill('test vessel 51');
    await expect(lost.locator('[data-record-id]')).toHaveCount(1);
    await expect(lost.locator('[data-record-id]')).toContainText('TEST VESSEL 51');
    await expect(lost.getByRole('button',{name:'LOAD MORE'})).toHaveCount(0);
    await shot('historical-loss');
    await search.fill('test vessel');
    await expect(lost.locator('[data-record-id]')).toHaveCount(25);
    await lost.getByRole('button',{name:'LOAD MORE'}).click();
    await expect(lost.locator('[data-record-id]')).toHaveCount(50);
    changed=true; failSecondPage=true;
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await expect(lost.getByRole('alert')).toContainText('Refresh interrupted');
    await expect(lost.locator('[data-record-id]')).toHaveCount(50);
    await expect(lost.getByText('TEST VESSEL 52',{exact:true})).toHaveCount(0);
    failSecondPage=false;
    await lost.getByRole('button',{name:'RETRY'}).click();
    await expect(lost.getByText('TEST VESSEL 52',{exact:true})).toBeVisible();
    await expect(lost.getByText('TEST VESSEL UPDATED',{exact:true})).toBeVisible();
    await expect(lost.locator('[data-record-id]')).toHaveCount(50);
    await lost.getByRole('button',{name:'LOAD MORE'}).click();
    await expect(lost.locator('[data-record-id]')).toHaveCount(51);
    await search.fill('');
    await expect(lost.locator('[data-record-id]')).toHaveCount(25);
  } finally {
    await page.unroute(routePattern,routePages);
  }
}
async function checkWithoutExtension(page,link,field) {
  // Keep the real new-tab interaction but never send the test vessel to Google.
  const href=await link.getAttribute('href');
  assert.equal(new URL(href).origin,'https://www.google.com');
  await link.evaluate(el=>el.href='about:blank');
  const popup=page.waitForEvent('popup');
  await link.click();
  await (await popup).close();
  await link.evaluate((el,url)=>el.href=url,href);
  await expect(field).toBeFocused();
}
async function pasteText(field,text) {
  return field.evaluate((el,text)=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData('text/plain',text);
    return !el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData}));
  },text);
}
async function beginSearch(link) {
  await link.evaluate(el => document.addEventListener('eco-imo-open', event => {
    el.dataset.imo = event.detail;
    event.preventDefault();
  }, {once:true}));
  await link.click();
  const {ticket,url}=JSON.parse(await link.getAttribute('data-imo'));
  assert.equal(new URL(url).origin,'https://www.google.com');
  return ticket;
}
async function returnResult(page,ticket,text='Vessel MSC NICOLE X (IMO 9214898, MMSI 636022661)') {
  return page.evaluate(detail => !document.dispatchEvent(new CustomEvent('eco-imo-result',
    {cancelable:true,detail:JSON.stringify(detail)})),{ticket,text});
}

async function exerciseSpcChoice(page, state, shot) {
  state.spcGroups=spcGroups;
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const dialog=await openEnquiry(page);
  await dialog.getByRole('button',{name:'Open SHARED FIXTURE',exact:true}).click();
  await dialog.getByLabel('VLSFO',{exact:true}).fill('450');
  const picker=dialog.getByRole('group',{name:'SPC WhatsApp group'});
  const send=dialog.locator('.center-command-bar .button.primary');
  await expect(picker).toBeVisible();
  await expect(picker.locator('[aria-pressed=true]')).toHaveCount(0);
  await expect(send).toBeDisabled();
  await picker.getByRole('button',{name:'PRIVATE',exact:true}).click();
  await expect(send).toHaveText(/send to private/i);
  await expect(send).toBeEnabled();
  await expect(picker).toContainText(spcGroups.private);
  await send.scrollIntoViewIfNeeded();
  await shot('spc-private');
  await picker.getByRole('button',{name:'MSC',exact:true}).click();
  await expect(picker).toContainText(spcGroups.msc);
  await expect(send).toHaveText(/send to msc/i);
  await send.click();
  await expect(picker).toHaveCount(0);
  assert.deepEqual(state.writes.filter(w=>w.action==='confirm').map(w=>w.spcDestination),['msc']);
  assert.ok(state.writes.every(w=>w.action==='confirm'||!w.spcDestination));
  await backToList(dialog);
  await dialog.getByRole('button',{name:/^new enquiry$/i,exact:true}).click();
  await dialog.getByLabel('Raw enquiry',{exact:true}).fill(raw);
  await expect(picker.locator('[aria-pressed=false]')).toHaveCount(2);
}
async function exerciseDraftCancellation(page, shot) {
  const batchId='73000000-0000-4000-8000-000000000003';
  const receipts=['SAMPLE NORTH','SAMPLE SOUTH','SAMPLE WEST'].map((name,i)=>({
    ...receipt,id:'73000000-0000-4000-8000-00000000001'+i,providerMessageId:'eco:split:sample:'+i,
    rawText:'Vessel: '+name+'\nPort: Singapore\nETA: 10 NOV\nLSMGO: 200 MT',batchId,batchSize:3,batchPosition:i+1,
  }));
  const saved={id:'74000000-0000-4000-8000-000000000001',reference:'SAMPLE',ownerId:owner.id,ownerName:owner.displayName,
    batchId,batchSize:3,batchPosition:1,status:'draft',revision:4,queue:null,port:sg,vessel:'SAMPLE EDITED',imo:'',eta:'',products:[],
    createdAt:receipt.receivedAt,updatedAt:receipt.receivedAt,source:{rawText:receipts[0].rawText,inboxId:receipts[0].id},
    reviewed:{vessel:'SAMPLE EDITED',imo:'',eta:'',remarks:'',products:[],viscosity:[],warnings:[],rmk:false,formattedText:'SAMPLE EDITED'}};
  receipts[0].enquiryId=saved.id;
  let first,done=false;
  await page.route('**/api/enquiries/inbox*',r=>r.fulfill({json:{items:receipts,nextCursor:null,unreadCount:0}}));
  await page.route('**/api/enquiries/records?scope=workbench*',r=>r.fulfill({json:{items:done?[]:[summary(saved)],nextCursor:null}}));
  await page.route('**/api/enquiries/records?batch=*',r=>{
    if(r.request().method()==='GET')return r.fulfill({json:{batchId,ownerId:owner.id,
      items:receipts.map(({id,rawText,receivedAt},i)=>({inboxId:id,rawText,receivedAt,multiple:true,record:i?null:saved}))}});
    const body=r.request().postDataJSON();
    assert.equal(body.action,'cancel-drafts');
    assert.equal(body.batchId,batchId);
    assert.deepEqual(body.items.map(item=>[item.inboxId,item.expectedRevision]),[[receipts[0].id,4],[receipts[2].id,0]]);
    assert.equal(body.items[0].id,saved.id);
    if(!first){first=body;return r.fulfill({status:503,json:{message:'Service unavailable'}});}
    assert.deepEqual(body,first);
    receipts[2].enquiryId=body.items[1].id;
    done=true;
    return r.fulfill({json:{requestId:body.requestId,ids:body.items.map(item=>item.id)}});
  });
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const work=await openEnquiry(page),group=work.locator('.center-queue-new .email-batch-group');
  const toggle=group.locator('.email-batch-toggle');
  if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
  await shot('draft-group');
  await group.locator('.email-batch-bar').getByRole('button',{name:'CANCEL',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'BULK CANCEL',exact:true});
  const choices=dialog.getByRole('checkbox');
  await expect(choices).toHaveCount(3);
  await expect(choices.first()).toHaveAccessibleName('SAMPLE EDITED');
  for(const box of await choices.all())await box.uncheck();
  await expect(dialog.getByText('CONFIRM CANCEL (0)')).toBeDisabled();
  await choices.first().check();
  await choices.last().check();
  await shot('draft-selection');
  const confirm=dialog.getByText('CONFIRM CANCEL (2)');
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('Service unavailable');
  await expect(choices.nth(1)).not.toBeChecked();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(group).toHaveCount(0);
  await expect(work.locator('.center-queue-new .center-incoming-row')).toHaveCount(1);
  await expect(work.locator('[data-incoming-id="'+receipts[1].id+'"]')).toBeVisible();
  assert.ok(done);
  await shot('draft-survivor');
  await page.unrouteAll({behavior:'wait'});
}

async function exerciseBatch(page, shot, dual) {
  const batchId='70000000-0000-4000-8000-000000000003';
  const rows=['SAMPLE RIVER','SAMPLE LAKE','SAMPLE RIVER'].map((vessel,i)=>({
    ...receipt,channel:'email',id:'60000000-0000-4000-8000-00000000000'+i,providerMessageId:'example-'+i,
    rawText:'Vessel: '+vessel+'\nPort: Singapore\nETA: '+(i+10)+' NOV\nVLSFO: 200 MT',
    batchId,batchSize:3,batchPosition:i+1,read:false,
  }));
  const viewport=page.viewportSize();
  const checkRetry=viewport.width===320;
  let sent, firstAttempt, lookups=0;
  const mutations=[];
  if(dual)await page.route('**/api/enquiries/records?scope=workbench*',r=>r.fulfill({json:{items:[],nextCursor:null,spcGroups}}));
  await page.route('**/api/enquiries/inbox*',route=>{
    const req=route.request();
    if(req.method()==='POST'){
      const {requestId,action,id}=req.postDataJSON();
      mutations.push(action);
      assert.ok(['read-batch','dismiss-batch'].includes(action));
      for(const row of rows)row[action==='read-batch'?'read':'dismissed']=true;
      return route.fulfill({json:{requestId,action,item:rows.find(row=>row.id===id),changedCount:rows.length,unreadCount:0}});
    }
    return route.fulfill({json:{items:sent?[]:rows,unreadCount:sent?0:rows.filter(r=>!r.read&&!r.dismissed).length,nextCursor:null}});
  });
  await page.route('**/api/enquiries/records?batch=*',async route=>{
    if(route.request().method()==='GET') return route.fulfill({json:{ownerId:owner.id,batchId,
      items:rows.map(({id,receivedAt,rawText})=>({inboxId:id,rawText,receivedAt,record:null}))}});
    const body=route.request().postDataJSON();
    if(checkRetry&&!firstAttempt){
      firstAttempt=body;
      return route.fulfill({status:503,json:{message:'Service unavailable'}});
    }
    sent=body;
    const stamp=rows[0].receivedAt;
    const confirmed=sent.items.map(({id,reviewed},i)=>({
      id,reference:'SAMPLE-'+i,ownerId:owner.id,ownerName:owner.displayName,revision:2,status:'confirmed',
      vessel:reviewed.vessel,imo:reviewed.imo,eta:reviewed.eta,products:reviewed.products,port:sg,
      createdAt:stamp,confirmedAt:stamp,updatedAt:stamp,batchId,batchPosition:i+1,batchSize:3,
      queue:{status:'awaiting_connection',queuedAt:stamp,delivery:i===1?'sent':dual&&i===2?'manual_review':'failed_before_send'},
      canResend:i===0||!dual&&i===2,canResendUnconfirmed:dual&&i===2,batchCanResend:true,
    }));
    await page.route('**/api/enquiries/records?id=*', route => {
      const id = new URL(route.request().url()).searchParams.get('id');
      const member = sent.items.find(item => item.id === id);
      assert.ok(member);
      return route.fulfill({json:{item:{...member,...confirmed.find(item => item.id === id)}}});
    });
    // Simulate a page boundary. The last member is visible only in bulk review.
    await page.route('**/api/enquiries/records?scope=workbench*',r=>r.fulfill({json:{
      items:confirmed.filter(row=>!row.outcome).slice(0,2),nextCursor:null,
    }}));
    await page.route('**/api/enquiries/records?sentBatch=*',r=>{
      const req=r.request();
      assert.equal(new URL(req.url()).searchParams.get('sentBatch'),batchId);
      if(req.method()==='GET')return r.fulfill({json:{ownerId:owner.id,batchId,items:confirmed.filter(v=>!v.outcome)}});
      const input=req.postDataJSON();
      const retry=input.action==='retry-batch';
      assert.ok(retry||input.action==='cancel-batch');
      assert.equal(input.dataMode,'live');
      assert.equal(input.batchId,batchId);
      const selection=retry?[confirmed[0],confirmed[2]]:[confirmed[1]];
      assert.deepEqual(input.items,selection.map(({id,revision,canResendUnconfirmed})=>({id,expectedRevision:revision,
        ...(canResendUnconfirmed && {unconfirmed:true})})));
      for(const item of confirmed)item.batchCanResend=false;
      for(const item of selection){
        item.revision++;
        if(retry){item.canResend=false;item.canResendUnconfirmed=false;item.queue.delivery='sent';}
        else item.outcome='cancelled';
      }
      return r.fulfill({json:{requestId:input.requestId,ids:selection.map(v=>v.id)}});
    });
    return route.fulfill({json:{requestId:sent.requestId,ids:sent.items.map(row=>row.id)}});
  });
  let reads=0;
  await page.route('**/api/parser/vessels',route=>{
    reads++;
    const body=route.request().postDataJSON();
    assert.deepEqual(body,{dataMode:'live',names:reads===1?['SAMPLE RIVER','SAMPLE LAKE']:['SAMPLE BAY']});
    return route.fulfill({json:reads===1?[{vessel:'SAMPLE RIVER',value:'9310226',edition:'2025 v1',
      url:'https://mrv.emsa.europa.eu/#public/emission-report'}]:[]});
  });
  await page.route('**/api/parser/fix',route=>{
    const input=route.request().postDataJSON();lookups++;
    if (input.current.vessel==='SAMPLE LAKE') return route.fulfill({json:{...input,suggestions:[]}});
    return route.fulfill({json:{...input,suggestions:[{field:'imo',vessel:input.current.vessel,value:'9310226',
      evidence:'Source',sourceUrl:'https://www.vesselfinder.com/vessels/details/9310226'}]}});
  });
  await page.goto(base,{waitUntil:'domcontentloaded'});
  const banner=page.locator('.inbox-banner-open');
  await expect(banner).toContainText('3 ENQUIRIES');
  await expect(banner).not.toContainText('SAMPLE RIVER');
  await shot('batch-arrival');
  await banner.click();
  if (viewport.width <= 760) {
    const workspace=page.getByRole('dialog',{name:'Enquiries',exact:true});
    const toggle=workspace.locator('.email-batch-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    await expect(workspace.getByRole('button',{name:'BULK REVIEW'})).toBeInViewport();
    await expect(workspace.locator('.phone-header')).toHaveCount(0);
    await expect(page.locator('.email-batch-line')).toHaveCount(0);
    await shot('batch-landing');
    await toggle.click();
    await workspace.getByRole('button',{name:'Open SAMPLE LAKE'}).click();
    await expect(workspace.getByLabel('Vessel',{exact:true})).toHaveValue('SAMPLE LAKE');
    await workspace.getByRole('button',{name:'Close workspace',exact:true}).click();
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    await page.locator('.inbox-notification-row .inbox-item').click();
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    await expect(workspace.getByRole('button',{name:'BULK REVIEW'})).toBeInViewport();
    await expect(workspace.locator('.phone-header')).toHaveCount(0);
    await workspace.getByRole('button',{name:'BULK REVIEW'}).click();
  }
  await expect(page.locator('.email-batch-line')).toHaveCount(3);
  assert.deepEqual(mutations,['read-batch']);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Notifications',exact:true}).click();
  const notifications=page.locator('.inbox-notification-row');
  await expect(notifications).toHaveCount(1);
  await expect(notifications.locator('.inbox-preview')).toHaveText('3 ENQUIRIES');
  await shot('batch-notifications');
  await notifications.locator('.inbox-item-clear').click();
  await expect(notifications).toHaveCount(0);
  assert.deepEqual(mutations,['read-batch','dismiss-batch']);
  await page.reload({waitUntil:'domcontentloaded'});
  const dialog=await openEnquiry(page),group=dialog.locator('.email-batch-group');
  await expect(group.locator('.center-incoming-row')).toHaveCount(0);
  const headings=dialog.locator('.center-incoming-list h3');
  if (viewport.width<=760) {
    await expect(headings).toHaveText([/^new$/i,/^sent$/i]);
    await expect(headings.first().locator('.lucide-inbox')).toBeVisible();
    await expect(headings.last().locator('.lucide-send')).toBeVisible();
    const colors=await headings.evaluateAll(nodes=>nodes.map(h=>getComputedStyle(h.querySelector('svg')).color));
    assert.notEqual(colors[0],colors[1]);
    for (const heading of await headings.all()) await expect(heading).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
    const add=dialog.getByRole('button',{name:'New enquiry',exact:true});
    await expect(add).toHaveText('');
    await expect(add.locator('.lucide-plus')).toBeVisible();
    await expect(group.locator('.email-batch-toggle')).toHaveAccessibleName('SAMPLE · 3 ENQUIRIES');
    await expect(group.locator('.email-batch-toggle')).toHaveText('SAMPLE');
    const badge=group.getByRole('button',{name:'BULK REVIEW'});
    await expect(badge).toHaveText('3');
    for (const target of [add,badge]) {
      const box=await target.boundingBox();
      assert.ok(box.width>=44 && box.height>=44);
    }
  } else {
    await expect(headings).toHaveText([/^new enquiries$/i,/^sent enquiries$/i]);
    await expect(headings.locator('svg')).toHaveCount(0);
    await expect(group.locator('.email-batch-bar')).toHaveCSS('border-top-style','solid');
    await expect(group.locator('.email-batch-toggle')).toHaveText('SAMPLE - 3 ENQUIRIES');
  }
  await group.scrollIntoViewIfNeeded();
  const cancelNew=group.locator('.email-batch-bar').getByRole('button',{name:'CANCEL',exact:true});
  if(viewport.width<=760)await expect(cancelNew).toHaveCount(0);
  await shot('batch-card');
  await group.locator('.email-batch-toggle').click();
  await expect(group.locator('.center-incoming-row')).toHaveCount(3);
  if (viewport.width <= 760) await expect(group.locator('.phone-summary')).toHaveText(['SAMPLE RIVER','SAMPLE LAKE','SAMPLE RIVER']);
  if (viewport.width <= 760) {
    const bounds=await group.boundingBox(), last=await group.locator('.center-incoming-row').last().boundingBox();
    assert.ok(await group.evaluate(el=>parseFloat(getComputedStyle(el).borderLeftWidth)>=3));
    assert.ok(last.x>bounds.x && last.y+last.height<=bounds.y+bounds.height+1);
  }
  await expect(cancelNew).toBeVisible();
  await shot('new-batch-expanded');
  await cancelNew.click();
  const cancelDialog=page.getByRole('dialog',{name:'BULK CANCEL',exact:true});
  await expect(cancelDialog.getByRole('checkbox',{checked:true})).toHaveCount(3);
  await expect(cancelDialog.getByText('CONFIRM CANCEL (3)')).toBeEnabled();
  await cancelDialog.getByRole('checkbox').nth(1).uncheck();
  await expect(cancelDialog.getByText('CONFIRM CANCEL (2)')).toBeEnabled();
  await shot('new-batch-cancel');
  await cancelDialog.getByRole('button',{name:'BACK',exact:true}).click();
  await expect(cancelDialog).toHaveCount(0);
  assert.equal(sent,undefined);
  await group.getByText('BULK REVIEW').click();
  const modal=page.getByRole('dialog',{name:/^(BULK REVIEW|REVIEW EMAIL BATCH)$/});
  await expect(modal).toHaveAccessibleName(viewport.width<=760?'BULK REVIEW':'REVIEW EMAIL BATCH');
  const inputs=modal.locator('.email-batch-imo input');
  await expect(inputs).toHaveCount(3);
  await expect(modal.locator('details')).toHaveCount(0);
  const send=modal.locator('.email-batch-foot .button.primary');
  await expect(send).toHaveText('SEND TO SPC (3)');
  if (viewport.width<=760) {
    await page.setViewportSize({width:viewport.width,height:568});
    await expect(modal.getByText(/\d+ \/ \d+ READY/i)).toHaveCount(0);
    for (const icon of ['.email-batch-actions button', '.email-batch-imo a']) {
      const control = modal.locator(icon).first();
      const box = await control.boundingBox(), symbol = await control.locator('svg').boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44 && symbol.width >= 24 && symbol.height >= 24);
    }
    await expect(modal.getByText('BULK IMO LOOKUP')).toBeInViewport({ratio:1});
    await expect(modal.locator('.email-batch-line').nth(1)).toBeInViewport({ratio:1});
    await expect(send).toBeInViewport({ratio:1});
    assert.ok((await modal.locator('.email-batch-rows').boundingBox()).height>=300);
    await shot('batch-compact');
    await page.setViewportSize(viewport);
  } else {
    await expect(modal.getByText('0 / 3 READY')).toBeVisible();
    await expect(modal.getByText('COMPLETE EVERY ENQUIRY FOR BULK SENDING.')).toBeVisible();
  }
  await expect(send).toBeDisabled();
  await modal.getByText('BULK IMO LOOKUP').click();
  const confirm=modal.getByRole('button',{name:'CONFIRM 9310226'});
  await expect(confirm).toHaveCount(2);
  assert.equal(reads,1);
  assert.equal(lookups,1);
  const vessel=modal.getByLabel('Vessel 2',{exact:true});
  const unmatched=modal.getByText('No verified match');
  await expect(unmatched).toBeVisible();
  await modal.getByRole('button',{name:'Close dialog',exact:true}).click();
  await expect(modal).toHaveCount(0);
  await group.getByText('BULK REVIEW').click();
  await expect(confirm).toHaveCount(2);
  await expect(unmatched).toBeVisible();
  await expect(inputs.first()).toHaveValue('');
  assert.equal(reads,1);
  assert.equal(lookups,1);
  await shot('batch-correction');
  await expect(modal.getByText(/EU MRV 2025/)).toHaveCount(2);
  const check=modal.getByRole('link',{name:'Check IMO for SAMPLE LAKE'});
  const ticket=await beginSearch(check);
  assert.equal(await returnResult(page,crypto.randomUUID()),false);
  assert.equal(await returnResult(page,ticket),true);
  assert.equal(await returnResult(page,ticket),false);
  await expect(vessel).toHaveValue('SAMPLE LAKE');
  await expect(inputs.nth(1)).toHaveValue('');
  await expect(modal.getByRole('button',{name:/Confirm MSC NICOLE X/i})).toBeVisible();
  await modal.getByRole('button',{name:'Dismiss suggestion'}).click();
  const stale=await beginSearch(check);
  await unmatched.click();
  await expect(vessel).toBeFocused();
  await inputs.nth(1).fill('1111111');
  assert.equal(await returnResult(page,stale),false);
  await vessel.fill('SAMPLE BAY');
  await expect(inputs.nth(1)).toHaveValue('');
  await modal.getByRole('button',{name:'Look up IMO for SAMPLE BAY'}).click();
  await expect(confirm).toHaveCount(3);
  assert.equal(reads,2);
  assert.equal(lookups,2);
  await expect(inputs.nth(1)).toHaveValue('');
  await vessel.fill('SAMPLE LAKE');
  await expect(confirm).toHaveCount(2);
  await checkWithoutExtension(page,check,inputs.nth(1));
  assert.ok(await pasteText(inputs.nth(1),'The IMO number for MSC NICOLE X is 9214898.'));
  await expect(inputs.first()).toHaveValue('');
  await expect(vessel).toHaveValue('SAMPLE LAKE');
  await expect(inputs.nth(1)).toHaveValue('');
  await expect(send).toBeDisabled();
  await expect(modal.getByRole('button',{name:'SAVE DRAFTS',exact:true})).toBeDisabled();
  await shot('batch-suggestion');
  await modal.getByRole('button',{name:/Confirm MSC NICOLE X/i}).click();
  await expect(vessel).toHaveValue('MSC NICOLE X');
  await expect(inputs.nth(1)).toHaveValue('9214898');
  assert.ok(await pasteText(vessel,'SAMPLE BAY (9876543)'));
  await expect(vessel).toHaveValue('SAMPLE BAY');
  await expect(inputs.nth(1)).toHaveValue('9876543');
  await modal.getByRole('button',{name:'Close dialog',exact:true}).click();
  if (viewport.width<=760) {
    await expect(modal).toHaveCount(0);
    assert.equal(sent,undefined);
    await group.getByText('BULK REVIEW').click();
    await expect(vessel).toHaveValue('SAMPLE BAY');
    await expect(inputs.nth(1)).toHaveValue('9876543');
  } else {
    await expect(modal.getByText('Discard unsaved changes?')).toBeVisible();
    await modal.getByRole('button',{name:'KEEP EDITING'}).click();
  }
  await expect(send).toBeDisabled();
  await expect(modal.getByText(/Please double-check suggested/)).toBeVisible();
  assert.ok(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && [...el.querySelectorAll('.email-batch-line,.email-batch-rows,.email-batch-foot')].every(n=>n.scrollWidth<=n.clientWidth+1)));
  await shot('batch-review');
  const pencil=modal.getByRole('button',{name:'Edit date and quantities for SAMPLE RIVER'}).first();
  await openDesktopControl(pencil);
  const fields=modal.locator('.batch-row-fields');
  await fields.getByLabel('ETA').fill('32 NOV');
  await fields.getByLabel('VLSFO MT').fill('310-330');
  await fields.getByLabel('LSMGO MT').fill('40');
  await expect(fields.getByLabel('ETA')).toHaveAttribute('aria-invalid','true');
  await fields.getByLabel('ETA').fill('13-14 NOV');
  await expect(confirm).toHaveCount(2);
  await expect(modal.getByRole('button',{name:'Save drafts and edit SAMPLE RIVER'}).first()).toBeEnabled();
  assert.ok(await fields.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await shot('batch-inline');
  await pencil.click();
  await expect(fields).toHaveCount(0);
  await confirm.first().click();
  await expect(send).toBeDisabled();
  await confirm.first().click();
  if(dual){
    await expect(send).toBeDisabled();
    await modal.getByRole('button',{name:'PRIVATE',exact:true}).click();
    await expect(send).toHaveText('SEND TO PRIVATE (3)');
  }
  await expect(send).toBeEnabled();
  await expect(modal.getByText('PREVIEW (3)')).toHaveCount(0);
  await expect(modal.locator('.email-batch-summary').last()).toContainText('SG 12 NOV');
  assert.equal(sent,undefined);
  assert.ok(await inputs.evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth+1)),'Show all seven IMO digits');
  await shot('batch-ready');
  if(checkRetry){
    await page.setViewportSize({width:320,height:510});
    await send.click();
    await expect(modal.getByRole('alert')).toBeInViewport({ratio:1});
    await expect(send).toBeInViewport({ratio:1});
    await shot('batch-retry');
    await page.setViewportSize(viewport);
  }
  await send.click();
  await expect(modal).toHaveCount(0);
  if(checkRetry)assert.deepEqual(sent,firstAttempt,'Retry the original request without creating another send.');
  assert.equal(sent.action,'confirm-batch');
  assert.match(sent.items[0].reviewed.formattedText,/13.*14 NOV.*310.*330.*LSMGO 40/);
  assert.equal(sent.items[0].source.rawText,rows[0].rawText);
  assert.ok(sent.items.every(row=>row.spcDestination===(dual?'private':undefined)));
  assert.match(sent.items[1].reviewed.formattedText,/SAMPLE BAY \(9876543\)/);
  assert.match(sent.items[2].reviewed.formattedText,/SAMPLE RIVER \(9310226\) \/ SG 12 NOV/);
  assert.equal(sent.items[1].source.rawText,rows[1].rawText);
  assert.equal(sent.items[1].reviewed.vessel,'SAMPLE BAY');
  assert.deepEqual(sent.items.map(i=>i.source.inboxId),rows.map(i=>i.id));
  assert.deepEqual(sent.items.map(i=>i.reviewed.imo),['9310226','9876543','9310226']);
  const list=dialog.getByRole('region',{name:'Sent enquiries',exact:true});
  const bulk=list.getByRole('button',{name:'BULK REVIEW',exact:true});
  const individual=list.locator('[data-commercial-id="'+sent.items[0].id+'"]');
  if(viewport.width<=760) await list.locator('.email-batch-toggle').click();
  const individualActions = await actionsFor(dialog,individual);
  for(const action of ['AMEND','STEM','LOST','POSTPONE'])await expect(individualActions.getByRole('button',{name:action,exact:true})).toBeVisible();
  await backToList(dialog);
  const bar=list.locator('.email-batch-bar');
  const resend=bar.getByRole('button',{name:'RESEND',exact:true});
  await expect(resend).toBeVisible();
  await bar.locator('.email-batch-toggle').click();
  await expect(individual).toHaveCount(0);
  await bar.scrollIntoViewIfNeeded();
  assert.ok(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await shot('group-resend');
  const cancelGroup=bar.getByRole('button',{name:'CANCEL',exact:true});
  if(viewport.width<=760){
    await expect(bar.locator('.phone-batch-alert')).toBeVisible();
    await expect(cancelGroup).toHaveCount(0);
    await bar.locator('.email-batch-toggle').click();
  }
  const review=page.locator('.sent-batch');
  await cancelGroup.click();
  await expect(review.getByRole('button',{name:'CONFIRM CANCEL (3)'})).toBeEnabled();
  await expect(review.locator('[data-delivery="manual_review"] input')).toHaveCount(dual?1:0);
  await review.getByRole('button',{name:'BACK'}).click();
  await expect(review.locator('.sent-batch-row')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  await resend.click();
  await expect(review.getByRole('button',{name:'CONFIRM RESEND (2)'})).toBeEnabled();
  await expect(review).not.toContainText('SAMPLE BAY');
  if(dual)await expect(review).toContainText('Delivery unconfirmed');
  await review.getByRole('button',{name:'BACK'}).click();
  await expect(review.locator('.sent-batch-row')).toHaveCount(3);
  await expect(review.locator('[data-delivery="failed_before_send"]')).toHaveCount(dual?1:2);
  await expect(review.getByRole('button',{name:'BULK CANCEL (3)'})).toBeEnabled();
  await expect(review.getByRole('button',{name:/AMEND|STEM|LOST|POSTPONE/})).toHaveCount(0);
  assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await shot('sent-batch');
  await review.getByRole('button',{name:'BULK RESEND (2)'}).click();
  await expect(review).not.toContainText('SAMPLE BAY');
  await expect(review.getByRole('checkbox')).toHaveCount(2);
  await shot('bulk-resend');
  await review.getByRole('button',{name:'CONFIRM RESEND (2)'}).click();
  await expect(review).toHaveCount(0);
  await expect(resend).toHaveCount(0);
  if(viewport.width>760)await bar.locator('.email-batch-toggle').click();
  await expect(individual).toHaveAttribute('data-delivery','sent');
  await expect(list.getByRole('button',{name:'RESEND',exact:true})).toHaveCount(0);
  await bulk.click();
  await expect(review.getByRole('button',{name:'BULK RESEND (0)'})).toBeDisabled();
  await review.getByRole('button',{name:'BULK CANCEL (3)'}).click();
  await expect(review.getByRole('button',{name:'CONFIRM CANCEL (3)'})).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  await expect((await actionsFor(dialog,individual)).getByRole('button',{name:'CANCEL',exact:true})).toBeVisible();
  await backToList(dialog);
  await bar.scrollIntoViewIfNeeded();
  await shot('group-cancel');
  await cancelGroup.click();
  await expect(review.getByRole('button',{name:'CONFIRM CANCEL (3)'})).toBeEnabled();
  await review.getByRole('checkbox').first().uncheck();
  await review.getByRole('checkbox').last().uncheck();
  await shot('bulk-cancel');
  await review.getByRole('button',{name:'CONFIRM CANCEL (1)'}).click();
  await expect(review).toHaveCount(0);
  await expect(list.locator('[data-commercial-id="'+sent.items[1].id+'"]')).toHaveCount(0);
  if (viewport.width <= 760) {
    // Revisit a linked notification with enough unrelated enquiries to push the sent group off screen.
    const linked=rows.map((row,i)=>({...row,read:true,dismissed:false,enquiryId:sent.items[i].id}));
    const others=Array.from({length:20},(_,i)=>({...receipt,read:true,providerMessageId:'other-'+i,
      id:'80000000-0000-4000-8000-'+String(i).padStart(12,'0')}));
    await page.route('**/api/enquiries/inbox*',r=>r.fulfill({json:{items:[...linked,...others],unreadCount:0,nextCursor:null}}));
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    await notifications.filter({hasText:'3 ENQUIRIES'}).locator('.inbox-item').click();
    await expect(list.locator('.email-batch-toggle')).toHaveAttribute('aria-expanded','false');
    await expect(bulk).toBeInViewport({ratio:1});
  }
  await page.unrouteAll({behavior:'wait'});
}
async function assertCardText(card, vessel){
  await expect(card.locator('strong')).toHaveText(vessel);
  assert.ok(await card.evaluate(row=>{
    const bounds=row.getBoundingClientRect(),walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT),boxes=[];
    while(walker.nextNode())if(walker.currentNode.textContent.trim()){
      const range=document.createRange();range.selectNodeContents(walker.currentNode);
      boxes.push(...[...range.getClientRects()].filter(box=>box.width>0&&box.height>0));
    }
    return boxes.every((a,index)=>a.left>=bounds.left-1&&a.right<=bounds.right+1&&a.top>=bounds.top-1&&a.bottom<=bounds.bottom+1&&boxes.slice(index+1).every(b=>Math.min(a.right,b.right)-Math.max(a.left,b.left)<=1||Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)<=1));
  }),'Full vessel, reference and status text must fit inside the card without overlap');
}
async function exerciseMultiple(context,theme,engine) {
  const state=await fixture(context), page=await context.newPage();
  const width=page.viewportSize().width;
  const shot=async name=>{
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await page.screenshot({path:resolve(out,[engine,width,theme,'multiple',name].join('-')+'.png'),animations:'disabled'});
  };
  const errors=[], requests=[];
  page.setDefaultTimeout(10000);
  page.on('request', r=>requests.push(new URL(r.url()).pathname));
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(theme=>localStorage.setItem('ecosystem.theme.v1',theme),theme);
  const parts=['1, SAMPLE SUN / ETA 12 JAN SGP / VLSFO (180CST) 90 MT\n','2, SAMPLE SEA / ETA 13 JAN 202 SGP / LSMGO 110 MT'];
  const batchId='71000000-0000-4000-8000-000000000003';
  const command='71000000-0000-4000-8000-000000000004';
  const original=parts.join('');
  const incoming={...receipt,rawText:original,splitCount:2,splitRequestId:command};
  let split, ai=0;
  await page.route('**/api/enquiries/inbox*',r=>{
    if (r.request().method()==='POST') {
      const {requestId,action}=r.request().postDataJSON();
      return r.fulfill({json:{requestId,action,item:incoming,changedCount:1,unreadCount:0}});
    }
    return r.fulfill({json:{items:split?[]:[incoming],nextCursor:null,unreadCount:0}});
  });
  await page.route('**/api/enquiries/records',async r=>{
    const body=r.request().postDataJSON();
    if(body?.action!=='split')return r.fallback();
    split=body;
    return r.fulfill({json:{batchId,size:2}});
  });
  const members=parts.map((rawText,i)=>({rawText,multiple:true,receivedAt:receipt.receivedAt,inboxId:'72000000-0000-4000-8000-00000000000'+i}));
  await page.route('**/api/enquiries/records?batch=*',r=>{
    if (r.request().method()==='GET') return r.fulfill({json:{ownerId:owner.id,batchId,items:members.map(row=>({
      ...row,record:[...state.records.values()].find(item=>item.source.inboxId===row.inboxId)??null,
    }))}});
    const {action,items,requestId}=r.request().postDataJSON();
    assert.equal(action,'save-batch');
    for (const [i,item] of items.entries()) {
      const {id,expectedRevision,reviewed}=item;
      assert.equal(expectedRevision,state.records.get(id)?.revision??0);
      state.records.set(id,{...item,...reviewed,ownerId:owner.id,ownerName:owner.displayName,revision:expectedRevision+1,
        batchId,batchPosition:i+1,batchSize:items.length,status:'draft',port:sg,reference:'SAMPLE-'+i,queue:null,
        createdAt:receipt.receivedAt,updatedAt:receipt.receivedAt,confirmedAt:null});
    }
    return r.fulfill({json:{requestId,ids:items.map(item=>item.id)}});
  });
  await page.route('**/api/parser/fix',r=>{
    ai++;
    const {requestId,action}=r.request().postDataJSON();
    assert.equal(action,'split');
    return r.fulfill({status:503,json:{requestId}});
  });
  try {
    await page.goto(base,{waitUntil:'domcontentloaded'});
    const work=await openEnquiry(page);
    await mobileNew(work);
    const raw=work.getByLabel('Raw enquiry',{exact:true});
    const button=work.getByRole('button',{name:'MULTIPLE',exact:true});
    await raw.fill('SAMPLE OAK / ETA 12 JAN SGP / LSMGO 90 MT');
    await expect(button).toBeEnabled();
    await expect(work.getByLabel('Vessel',{exact:true})).toHaveValue('SAMPLE OAK');
    assert.equal(requests.some(p=>p.includes('MultipleDialog-')),false);
    assert.equal(ai,0);
    await shot('parser');
    await raw.fill('SAMPLE SUN\nDELIVERY 13 JAN\nSAMPLE SEA');
    await expect(button).toBeEnabled();
    await work.getByLabel('Vessel',{exact:true}).fill('EDITED VESSEL');
    await button.click();
    const modal=page.getByRole('dialog',{name:'MULTIPLE',exact:true});
    await expect(modal.getByText(/AI UNAVAILABLE/)).toBeVisible();
    await expect(modal.getByRole('checkbox')).toHaveCount(0);
    await expect(modal.getByText('CONFIRM SPLIT')).toBeDisabled();
    await modal.getByRole('button',{name:'SPLIT',exact:true}).click();
    await modal.getByRole('button',{name:'Start at SAMPLE',exact:true}).click();
    await expect(modal.getByText('CONFIRM SPLIT')).toBeEnabled();
    await shot('edited-fields');
    await modal.getByRole('button',{name:/close/i}).click();
    await expect(work.getByLabel('Vessel',{exact:true})).toHaveValue('EDITED VESSEL');
    await backToList(work);
    await work.locator('[data-incoming-id="'+receipt.id+'"]').getByRole('button').first().click();
    await expect(modal).toBeVisible();
    await expect(modal.getByText('CONFIRM SPLIT')).toBeEnabled();
    await expect(modal.getByLabel('Enquiry 2',{exact:true})).toHaveText(parts[1]);
    await shot('review');
    await modal.getByText('JOIN PREVIOUS').click();
    await expect(modal.getByText('COUNT MISMATCH')).toBeVisible();
    await expect(modal.getByText('CONFIRM SPLIT')).toBeDisabled();
    await modal.getByRole('button',{name:/close/i}).click();
    await work.getByRole('button',{name:/^MULTIPLE/}).click();
    await modal.getByText('CONFIRM SPLIT').click();
    const batch=page.getByRole('dialog',{name:width<=760?'BULK REVIEW':'REVIEW MULTIPLE ENQUIRIES',exact:true});
    await expect(batch).toBeVisible();
    await expect(batch.getByLabel('Vessel 1',{exact:true})).toHaveValue('SAMPLE SUN');
    await expect(batch.getByLabel('Vessel 2',{exact:true})).toHaveValue('SAMPLE SEA');
    await expect(batch.getByRole('button',{name:/SEND TO/})).toBeDisabled();
    assert.deepEqual(split.parts,parts);
    assert.equal(split.splitRequestId,command);
    assert.equal(ai,1);
    assert.ok(state.writes.every(v=>v.action==='save'));
    assert.deepEqual(errors,[]);
    await shot('batch');
    const send=batch.getByRole('button',{name:/SEND TO/});
    const first=batch.locator('.email-batch-line').first(), last=batch.locator('.email-batch-line').last();
    await first.locator('.email-batch-imo input').fill('9319466');
    await last.locator('.email-batch-imo input').fill('9876543');
    if (width<=760) await expect(batch.getByText(/\d+ \/ \d+ READY/i)).toHaveCount(0);
    else await expect(batch.getByText('0 / 2 READY')).toBeVisible();
    await expect(first.locator('.email-batch-status')).toHaveText(/review/i);
    await expect(first).toContainText(/180 spotted/i);
    await expect(last).toContainText(/Incomplete year/i);
    await expect(send).toBeDisabled();
    if (width<=760) {
      const back=work.getByRole('button',{name:'Back to bulk review'});
      const edit=first.getByRole('button',{name:'Save drafts and edit SAMPLE SUN'});
      await expect(edit.locator('svg.lucide-square-pen')).toBeVisible();
      await edit.click();
      const spec=work.getByRole('button',{name:'180cst max',exact:true});
      await expect(work.locator('.enquiry-review')).toContainText(/180 spotted/i);
      state.failNext=width===320;
      await spec.click();
      await back.click();
      if (width===320) {
        await expect(work.getByRole('alert')).toBeVisible();
        await expect(spec).toHaveAttribute('aria-pressed','true');
        await expect(batch).toHaveCount(0);
        await back.click();
      }
      await expect(first.locator('.email-batch-status')).toHaveText(/ready/i);
      await expect(first).toContainText('180CST MAX');
      await expect(first).not.toContainText(/180 spotted/i);
      await expect(send).toBeDisabled();
      await last.getByRole('button',{name:'Save drafts and edit SAMPLE SEA'}).click();
      const eta=work.getByLabel('ETA',{exact:true});
      await eta.fill('13 JAN 202');
      await expect(eta).toHaveAttribute('aria-invalid','true');
      await expect(work.locator('.enquiry-review')).toContainText(/Incomplete year/i);
      await eta.fill('13 JAN 2027');
      await expect(eta).toHaveAttribute('aria-invalid','false');
      await expect(work.locator('.enquiry-review').filter({hasText:/Incomplete year/i})).toHaveCount(0);
      await back.click();
      await expect(batch.locator('.email-batch-status')).toHaveText([/^ready$/i,/^ready$/i]);
      await expect(batch.locator('.batch-warning')).toHaveCount(0);
      await expect(send).toBeEnabled();
      await shot('corrected');
      await edit.click();
      await expect(spec).toHaveAttribute('aria-pressed','true');
      await spec.click();
      await back.click();
      await expect(first.locator('.email-batch-status')).toHaveText(/review/i);
      await expect(first).toContainText(/180 spotted/i);
      await expect(send).toBeDisabled();
    } else {
      await last.getByRole('button',{name:'Edit date and quantities for SAMPLE SEA'}).click();
      await last.getByLabel('ETA',{exact:true}).fill('13 JAN 2027');
      await expect(last).not.toContainText(/Incomplete year/i);
      await expect(batch.getByText('1 / 2 READY')).toBeVisible();
      await expect(send).toBeDisabled();
    }
    assert.deepEqual(errors,[]);
  } catch(error) { await shot('failure').catch(()=>{}); throw error; }
}

for(const [engine,kind] of [['chromium',chromium],['webkit',webkit]]){
  if(process.env.ECO_TEST_ENGINE&&process.env.ECO_TEST_ENGINE!==engine)continue;
  const browser=await kind.launch({headless:true});
  try{for(const width of [1920,1440,980,320,390])for(const theme of ['light','dark']){
    if(process.env.ECO_TEST_WIDTH&&Number(process.env.ECO_TEST_WIDTH)!==width||process.env.ECO_TEST_THEME&&process.env.ECO_TEST_THEME!==theme)continue;
    const settings={viewport:{width,height:1000},isMobile:width<760,hasTouch:width<760,colorScheme:theme,reducedMotion:'reduce'};
    const context=await browser.newContext(settings);await installStagingCookies(context,base);
    const state=await fixture(context),page=await context.newPage(),errors=[];
    page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(theme=>localStorage.setItem('ecosystem.theme.v1',theme),theme);
    const shot=async name=>{assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No horizontal page overflow');await page.screenshot({path:resolve(out,`${engine}-${width}-${theme}-${name}.png`),fullPage:true,animations:'disabled'});};
    try{
      if (width===1440 && theme==='light') await exercisePagedReports(page,shot);
      if ([320,390,1440].includes(width)) {
        const splitContext=await browser.newContext(settings);
        try {
          await installStagingCookies(splitContext,base);
          await exerciseMultiple(splitContext,theme,engine);
        } finally {await splitContext.close();}
        await exerciseDraftCancellation(page,shot);
        await exerciseBatch(page,shot,theme==='dark');
        const emptyContext=await browser.newContext(settings);
        try {
          await installStagingCookies(emptyContext,base);
          const emptyState=await fixture(emptyContext), editor=await emptyContext.newPage();
          await editor.addInitScript(theme=>localStorage.setItem('ecosystem.theme.v1',theme),theme);
          await editor.goto(base,{waitUntil:'domcontentloaded'});
          const work=await openEnquiry(editor);
          await work.locator(`[data-incoming-id="${receipt.id}"]`).getByRole('button',{name:'Open SHARED FIXTURE',exact:true}).click();
          const input=work.getByLabel('Raw enquiry',{exact:true});
          await expect(input).toHaveValue(raw);
          await expect(input).toBeVisible();
          if(theme==='dark') await input.fill('');
          else await work.getByRole('button',{name:'CLEAR',exact:true}).click();
          await expect(work.getByLabel('Vessel',{exact:true})).toHaveValue('');
          await editor.screenshot({path:resolve(out,`${engine}-${width}-${theme}-empty-incoming.png`),animations:'disabled'});
          await work.getByRole('button',{name:'CANCEL ENQUIRY',exact:true}).click();
          const cancel=editor.getByRole('dialog',{name:'CANCEL ENQUIRY',exact:true});
          await cancel.getByRole('button',{name:'CANCEL ENQUIRY',exact:true}).click();
          // The incoming form was already empty. Wait for the replacement before typing again.
          await expect(cancel).toHaveCount(0);
          await expect(work.getByRole('button',{name:'CANCEL ENQUIRY',exact:true})).toHaveCount(0);
          await expect.poll(()=>[...emptyState.records.values()][0]?.outcome).toBe('cancelled');
          assert.equal([...emptyState.records.values()][0].source.rawText,raw);
          await mobileNew(work);
          await expect(input).toBeEditable();
          await expect(work.getByLabel('Standard format',{exact:true})).toHaveValue('');
          await expect(work.getByRole('region',{name:'Overview'})).toHaveText('Overview');
          await input.fill('VESSEL: SAMPLE FUEL\nIMO: 9319466\nPORT: SINGAPORE\nETA: 20 OCT 2026\nHSFO: 180 MT\nLSMGO: 40-60 MT');
          const preview=work.getByLabel('Standard format',{exact:true});
          await expect(preview).toHaveValue(/HSFO 180 MT.*LSMGO 40-60 MT/);
          await expect(preview).toHaveJSProperty('readOnly',true);
          if (width < 760) {
            await expect(work.locator('.phone-fold')).toHaveJSProperty('open',false);
            await expect(work.locator('.enquiry-terms + .phone-fold')).toBeVisible();
          }
          await work.getByRole('button',{name:'RMK500',exact:true}).click();
          const mgo=work.getByRole('button',{name:'MGO S0.5% MAX',exact:true});
          await mgo.click();
          await expect(preview).toHaveValue(/\*RMK500 180 MT\* \/ MGO S0\.5% MAX 40-60 MT$/);
          await preview.scrollIntoViewIfNeeded();
          await editor.screenshot({path:resolve(out,`${engine}-${width}-${theme}-specifications.png`),animations:'disabled'});
          await work.getByLabel('LSMGO',{exact:true}).fill('');
          await expect(work.locator('.enquiry-reminders')).toContainText('Confirm the LSMGO quantity');
          await expect(work.getByRole('button',{name:'Send to SPC',exact:true})).toBeDisabled();
          await mgo.click();
          await work.getByLabel('LSMGO',{exact:true}).fill('60');
          await expect(preview).toHaveValue(/RMK500 180 MT.*LSMGO 60 MT$/);
        } finally {await emptyContext.close();}
        const choiceContext=await browser.newContext(settings);
        try {
          await installStagingCookies(choiceContext,base);
          const choiceState=await fixture(choiceContext), choicePage=await choiceContext.newPage();
          await choicePage.addInitScript(theme=>localStorage.setItem('ecosystem.theme.v1',theme),theme);
          await exerciseSpcChoice(choicePage,choiceState,async name=>{
            assert.ok(await choicePage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
            await choicePage.screenshot({path:resolve(out,`${engine}-${width}-${theme}-${name}.png`),animations:'disabled'});
          });
        } finally {await choiceContext.close();}
      }
      await page.goto(base,{waitUntil:'domcontentloaded'});let dialog=await openEnquiry(page);
      const newQueue=dialog.getByRole('region',{name:'New enquiries',exact:true});
      if (width < 760) await expect(dialog.locator('.center-incoming-list h3 small')).toHaveCount(0);
      await newQueue.locator(`[data-incoming-id="${receipt.id}"]`).getByRole('button',{name:'Open SHARED FIXTURE',exact:true}).click();
      const rawInput=dialog.getByLabel('Raw enquiry',{exact:true});
      await expect(rawInput).toHaveValue(raw);await expect(rawInput).toBeEditable();
      await page.evaluate(() => document.fonts.ready);
      await checkEnquiryTabs(dialog);
      if (width < 760) await newQueue.locator(`[data-incoming-id="${receipt.id}"]`).getByRole('button',{name:'Open SHARED FIXTURE',exact:true}).click();
      if (width < 760) await checkMobileCopy(dialog);
      if ([320,390,1440].includes(width)) {
        const before=await dialog.getByLabel('Vessel',{exact:true}).inputValue();
        const check=dialog.getByRole('link',{name:'CHECK IMO',exact:true});
        const ticket=await beginSearch(check);
        assert.equal(await returnResult(page,ticket),true);
        const proposal=dialog.locator('.enquiry-imo-review');
        await expect(proposal).toContainText('MSC NICOLE X (9214898)');
        await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue(before);
        await proposal.scrollIntoViewIfNeeded();
        await shot('single-check');
        await proposal.getByRole('button',{name:'Dismiss'}).click();
        await expect(proposal).toHaveCount(0);
        const vessel=dialog.getByLabel('Vessel',{exact:true}), imo=dialog.getByLabel('IMO',{exact:true});
        await expect(vessel).toHaveValue(before);
        const original=await imo.inputValue();
        await checkWithoutExtension(page,check,imo);
        assert.equal(await pasteText(imo,'9214898'),false);
        assert.ok(await pasteText(vessel,'MSC NICOLE X (IMO 9214898)'));
        await expect(proposal).toContainText('MSC NICOLE X (9214898)');
        assert.ok(await pasteText(vessel,'MSC NICOLE X (IMO 9214897)'));
        await expect(proposal).toHaveCount(0);
        assert.ok(await pasteText(imo,'Vessel MSC NICOLE X (IMO 9214898, MMSI 636022661)'));
        await expect(proposal).toContainText('MSC NICOLE X (9214898)');
        await expect(imo).toHaveValue(original);
        await expect(vessel).toHaveValue(before);
        await expect(dialog.getByRole('button',{name:'Send to SPC',exact:true})).toBeDisabled();
        await proposal.getByRole('button',{name:'Confirm',exact:true}).click();
        await expect(vessel).toHaveValue('MSC NICOLE X');
        await expect(imo).toHaveValue('9214898');
        await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue(/MSC NICOLE X \(9214898\)/);
        await vessel.fill(before);await imo.fill(original);
      }
      await expect(rawInput).toHaveValue(raw);
      await expect(dialog.getByLabel('ETA',{exact:true})).toHaveValue('25 OCT 2026');
      await expandEnquiry(dialog,'Remarks');
      await expect(dialog.getByRole('textbox',{name:'Remarks',exact:true})).toHaveValue('');
      await expect(dialog.getByRole('button',{name:'COQ REQUIRED',exact:true})).toHaveAttribute('aria-pressed','false');
      // Unsupported CBM keeps source cautions; the trader supplies reviewed MT.
      await dialog.getByLabel('VLSFO',{exact:true}).fill('450');
      // Keep the raw parse fixture stable; this is the trader-reviewed vessel name.
      await dialog.getByLabel('Vessel',{exact:true}).fill(longVessel);
      await expect(dialog.getByRole('button',{name:'Send to SPC',exact:true})).toBeEnabled();
      const buyer=dialog.getByLabel('Buyer',{exact:true}),port=dialog.getByLabel('Port',{exact:true});
      if (width < 760) {
        await expect(buyer).toHaveCount(0);
        await expect(rawInput).toBeVisible();
        const [source, output, overview, vessel] = await Promise.all([rawInput, dialog.getByLabel('Standard format',{exact:true}),
          dialog.getByRole('region',{name:'Overview'}), dialog.getByLabel('Vessel',{exact:true})].map(field => field.boundingBox()));
        assert.ok(source.y + source.height <= output.y && output.y + output.height <= overview.y && overview.y + overview.height <= vessel.y);
      } else {
        await expect(buyer).toBeVisible();
        await expect(buyer).toBeDisabled();
        await expect(buyer).toHaveValue('COMING IN ECO 2.0');
        assert.notEqual(await buyer.evaluate(node=>getComputedStyle(node).backgroundColor),await dialog.getByLabel('Vessel',{exact:true}).evaluate(node=>getComputedStyle(node).backgroundColor));
      }
      await expect(port).toBeEditable();await expect(port).toHaveValue(/singapore/i);
      await expect(dialog.getByRole('combobox',{name:'Port',exact:true})).toHaveCount(1);
      if (width >= 760) await expect(dialog.getByRole('button',{name:'Feedback for ecosystem',exact:true})).toHaveCSS('background-color','rgb(0, 111, 238)');
      const clear=dialog.getByRole('button',{name:'CLEAR',exact:true});
      const cancelDraft=dialog.getByRole('button',{name:'CANCEL ENQUIRY',exact:true});
      if (width < 760) {
        const multiple = dialog.getByRole('button',{name:'MULTIPLE',exact:true});
        const [left,right] = await Promise.all([multiple.boundingBox(),clear.boundingBox()]);
        assert.ok(left && right && Math.abs(left.y-right.y)<1 && left.x+left.width<=right.x && right.height>=44);
        assert.ok(await clear.evaluate(node => node.previousElementSibling?.textContent.trim()==='MULTIPLE' &&
          node.parentElement.scrollWidth<=node.parentElement.clientWidth+1));
        await expect(dialog.locator('.center-draft-actions button')).toHaveText(['CANCEL ENQUIRY']);
        await expect(cancelDraft.locator('svg')).toHaveCount(1);
        await cancelDraft.scrollIntoViewIfNeeded();
        await expect(cancelDraft).toBeInViewport({ratio:1});
      } else {
        assert.ok(await clear.evaluate(node => node.nextElementSibling?.textContent === 'CANCEL ENQUIRY'));
        const [clearBox,cancelBox]=await Promise.all([clear.boundingBox(),cancelDraft.boundingBox()]);
        assert.ok(clearBox && cancelBox && Math.abs(clearBox.y-cancelBox.y)<1 && clearBox.x<cancelBox.x, 'CANCEL ENQUIRY sits next to CLEAR');
      }
      await expect(dialog.locator('.enquiry-review')).toContainText('CBM');
      await expect(dialog.locator('.enquiry-review')).not.toContainText('Select an entity');
      const eta=dialog.getByLabel('ETA',{exact:true});
      if (width < 760) {
        const calendar=dialog.getByRole('button',{name:'ETA calendar'});
        await calendar.click();
        const from=dialog.getByLabel('ETA from'), to=dialog.getByLabel('ETA to');
        await from.fill('2026-10-26');
        await expect(eta).toHaveValue('26 OCT 2026');
        await from.fill('2026-12-31');
        await to.fill('2027-01-12');
        await expect(eta).toHaveValue('31 DEC 2026 - 12 JAN 2027');
        await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue(/SG 31 DEC - 12 JAN /);
        await calendar.click();
        await expect(from).toBeHidden();
        await calendar.click();
        await expect(to).toHaveAttribute('min','2026-12-31');
        await expect(from).toHaveAttribute('max','2027-01-12');
        await from.fill('2026-12-30');
        await expect(to).toHaveValue('2027-01-12');
        await to.fill('');
        await expect(eta).toHaveValue('30 DEC 2026');
        await calendar.click();
      }
      await eta.fill('25 OCT 2026 - 28');
      await expect(eta).toHaveAttribute('aria-invalid','true');
      await expect(dialog.locator('.enquiry-review')).toContainText('incomplete');
      await expect(dialog.getByRole('button',{name:'Send to SPC',exact:true})).toBeDisabled();
      await eta.fill('25 OCT 2026');
      await eta.blur();
      await expect(eta).toHaveValue('25 OCT 2026');
      await eta.fill('26 OCT');
      await eta.blur();
      await expect(eta).toHaveValue('26 OCT 2026');
      state.failNext=true;
      await dialog.getByRole('textbox',{name:'Remarks',exact:true}).fill('REVIEWED REMARK');
      await expect(dialog.getByRole('alert')).toContainText(/fetch|load|network|saved/i);
      await dialog.getByRole('button',{name:'Retry',exact:true}).click();
      await expect.poll(()=>state.writes.length).toBe(2);assert.equal(state.writes[0].requestId,state.writes[1].requestId);
      assert.equal(state.records.size,1);const id=state.writes[0].id;
      await expect(dialog.getByRole('button',{name:'Save draft',exact:true})).toHaveCount(0);
      await expect(dialog.getByRole('alert')).toHaveCount(0);
      const history=dialog.getByRole('region',{name:'Vessel history',exact:true});
      await expect(history).toContainText('DUP-EXACTTEST TRADER A');
      await expect(history).toContainText('DUP-PARTIALTEST TRADER B');
      await expect(history).toContainText('5 Oct 2026SUPPLIER A · SUPPLIER B');
      const remark='REMARK: OLD RECORD, NAME MATCHED BUT UNCERTAIN IMO';
      const matchNote=history.getByText(remark,{exact:true});
      await expect(matchNote).toHaveCount(1);
      const matchedRow=history.locator('[data-outcome]').filter({hasText:'SUPPLIER C'});
      await expect(matchNote).toHaveCSS('color',await matchedRow.locator('strong').evaluate(el=>getComputedStyle(el).color));
      if(width===1920) assert.ok(await matchNote.evaluate(el=>{
        const supplier=document.createRange();
        supplier.selectNodeContents(el.parentElement.firstChild);
        const label=supplier.getBoundingClientRect(), note=el.getBoundingClientRect();
        return el.getClientRects().length===1 && note.left>label.right && note.top<label.bottom;
      }), 'The old-record remark fits beside the supplier');
      await expect(matchedRow).toContainText(remark);
      await expect(history).not.toContainText(/name only/i);
      await expect(history).toContainText('6 Oct 2026NOT TIMELY OFFERED');
      const reminders=dialog.locator(width < 760 ? '.enquiry-reminders' : '.center-command-bar + .enquiry-reminders');
      await expect(reminders.getByRole('heading',{name:'Overview'})).toBeVisible();
      await expect(reminders).not.toContainText(/\bdraft\b/i);
      await expect(reminders.locator('.enquiry-review')).toContainText('CBM');
      await expect(reminders).not.toContainText(/review\s*\(\d+\)/i);
      await expect(reminders.getByRole('region',{name:'Vessel history'})).toBeVisible();
      await history.scrollIntoViewIfNeeded();
      assert.ok(await history.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && [...el.children].every(row=>
        getComputedStyle(row).borderInlineStartWidth==='4px' && row.scrollWidth<=row.clientWidth+1)));
      await shot('vessel-history');
      await backToList(dialog);
      await assertCardText(dialog.locator(`[data-commercial-id="${id}"]`),longVessel);
      await dialog.locator(`[data-commercial-id="${id}"]`).scrollIntoViewIfNeeded();await shot('saved-draft');
      assert.equal(state.records.get(id).source.rawText,raw);assert.equal(state.records.get(id).reviewed.remarks,'REVIEWED REMARK');
      assert.equal(state.records.get(id).reviewed.eta,'26 OCT 2026','Editing the date without a year preserves the explicitly supplied year');
      assert.equal(state.records.get(id).reviewed.buyerId,null);
      assert.ok(state.records.get(id).reviewed.warnings.some(value=>value.includes('CBM')));
      assert.ok(await page.evaluate(id=>!Object.keys(localStorage).some(key=>localStorage.getItem(key)?.includes(id)),id),'No LIVE record persisted locally');

      // This receipt was once saved by the older parser with its original blank ETA.
      const oldDraft=state.records.get(id);
      const dateWarning='The delivery month is missing. Confirm the full delivery dates.';
      oldDraft.source.parserVersion='eco-fcuno-2026-11-30-v5';
      oldDraft.source.parsed.fields.eta='';
      oldDraft.source.parsed.standardText=oldDraft.source.parsed.standardText.replace('SG 25 OCT','SG [CONFIRM DATES]');
      oldDraft.reviewed.eta=oldDraft.eta='';
      oldDraft.reviewed.formattedText=oldDraft.reviewed.formattedText.replace('SG 26 OCT','SG [CONFIRM DATES]');
      oldDraft.reviewed.warnings.push(dateWarning);
      await page.reload({waitUntil:'domcontentloaded'});dialog=await openEnquiry(page);
      await dialog.locator('[data-commercial-id]').getByRole('button',{name:'Open '+longVessel,exact:true}).click();
      await expect(dialog.getByRole('textbox',{name:'Remarks',exact:true})).toHaveValue('REVIEWED REMARK');
      await expect(dialog.getByLabel('Raw enquiry',{exact:true})).toHaveValue(raw);
      await expect(dialog.getByLabel('ETA',{exact:true})).toHaveValue('25 OCT 2026');
      await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue(/\/ SG 25 OCT \/ VLSFO/);
      await expect(dialog.locator('.enquiry-review')).not.toContainText(dateWarning);
      await expect(dialog.locator('[data-incoming-id]')).toHaveCount(0);
      state.conflictNext=true;await dialog.getByLabel('Vessel',{exact:true}).fill('UNSAVED CHANGE');
      await expect(dialog.getByRole('alert')).toContainText('Enquiry changed');
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('UNSAVED CHANGE');
      await dialog.getByRole('button',{name:'Load latest',exact:true}).click();
      await dialog.getByRole('button',{name:'Keep editing',exact:true}).click();
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('UNSAVED CHANGE');
      await dialog.getByRole('button',{name:'Load latest',exact:true}).click();
      await dialog.getByRole('button',{name:'Discard and load latest',exact:true}).click();
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue(reviewedVessel);
      await expandEnquiry(dialog,'Remarks');
      const firstSpec=dialog.getByRole('button',{name:'80cst min',exact:true});
      const finalSpec=dialog.getByRole('button',{name:'180cst max',exact:true});
      const standard=dialog.getByLabel('Standard format',{exact:true});
      await expect(dialog.locator('.enquiry-review')).toContainText(/180 \/ RMK spotted/i);
      await firstSpec.click();await expect(firstSpec).toHaveAttribute('aria-pressed','true');
      await finalSpec.click();await expect(firstSpec).toHaveAttribute('aria-pressed','false');
      await expect(finalSpec).toHaveAttribute('aria-pressed','true');
      await expect(standard).toHaveValue(/VLSFO \*180CST MAX\* 450 MT/);
      await expect(dialog.locator('.enquiry-review')).toContainText(/RMK spotted/i);
      await expect(dialog.locator('.enquiry-review')).not.toContainText(/180.*spotted/i);
      await expect(dialog.locator('.enquiry-review')).toContainText('CBM');
      await expect(dialog.getByRole('button',{name:'Send to SPC',exact:true})).toBeEnabled();
      await dialog.getByRole('button',{name:'Send to SPC',exact:true}).click();
      await expect(dialog.getByRole('button',{name:'Save draft',exact:true})).toHaveCount(0);
      await expect(dialog).toContainText('Awaiting connection');
      await expect(dialog.getByLabel('Vessel',{exact:true})).toBeDisabled();
      assert.equal(state.records.get(id).status,'confirmed');assert.equal(state.records.size,1);
      assert.deepEqual(state.records.get(id).reviewed.viscosity,['180cst max']);
      await backToList(dialog);
      await assertCardText(dialog.locator(`[data-commercial-id="${id}"]`), width < 760 ? reviewedVessel : `${reviewedVessel} (9319466) / SG 25 OCT / VLSFO 450 MT`);
      if (width >= 760) await expect(dialog.locator(`[data-commercial-id="${id}"] .center-queue-summary`)).toHaveAttribute('title',new RegExp(reviewedVessel));
      await dialog.locator(`[data-commercial-id="${id}"]`).scrollIntoViewIfNeeded();await shot('confirmed');
      const otherId='40000000-0000-4000-8000-000000000002';
      state.records.set(otherId,{...structuredClone(state.records.get(id)),id:otherId,ownerId:other.id,ownerName:other.displayName,vessel:otherVessel,reviewed:{...state.records.get(id).reviewed,buyerText:'PRIVATE BUYER',remarks:'PRIVATE REMARK'},source:{...state.records.get(id).source,inboxId:null,rawText:'PRIVATE SOURCE'}});
      const refreshed=page.waitForResponse(response=>new URL(response.url()).searchParams.get('scope')==='workbench');
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await refreshed;
      await expect(dialog.locator(`[data-commercial-id="${otherId}"]`)).toHaveCount(0);
      for(const field of [otherVessel,'PRIVATE SOURCE','PRIVATE BUYER','PRIVATE REMARK'])await expect(dialog).not.toContainText(field);
      await shot('owner-queue');
      assert.equal(await dialog.locator('.center-incoming-list').evaluate(el=>getComputedStyle(el).overflowY), 'visible');
      const ownCard = dialog.locator(`[data-commercial-id="${id}"]`);
      if (width < 760) await expect(ownCard).toHaveCSS('margin-bottom','0px');
      state.records.get(id).queue.delivery = 'manual_review';
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await expect(ownCard).toContainText('Delivery unconfirmed');
      await expect(ownCard.getByRole('button',{name:'RESEND',exact:true})).toBeEnabled();
      await expect(ownCard.getByRole('button',{name:/alert administrator/i})).toHaveCount(0);
      Object.assign(state.records.get(id).queue, {delivery:'failed_before_send',attempts:2});
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await expect(ownCard).toContainText('Failed to send · 2 attempts');
      await ownCard.getByRole('button',{name:/alert administrator/i}).click();
      await expect(ownCard).toContainText('Email queued');
      await expect(ownCard.getByRole('button',{name:/alert requested/i})).toBeDisabled();
      await expect(ownCard).toContainText('WhatsApp queued');
      state.records.get(id).queue.alert={email:'accepted',whatsapp:'accepted',automatic:false};
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await expect(ownCard.getByRole('button',{name:/admin alerted/i})).toBeDisabled();
      await shot('escalation');
      Object.assign(state.records.get(id).queue,{outage:'paused',attempts:0,alert:{email:'accepted',whatsapp:'failed',automatic:true}});
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await expect(ownCard).toContainText('Dispatcher paused');
      await expect(ownCard).toContainText('WhatsApp failed');
      await shot('paused');
      delete state.records.get(id).queue.outage;
      delete state.records.get(id).queue.alert;
      await ownCard.getByRole('button',{name:'RESEND',exact:true}).click();
      await expect(ownCard).toContainText('Queued for WhatsApp');
      state.records.get(id).queue.delivery = 'sent';
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      if(width<760) await expect(ownCard).toHaveAttribute('data-delivery','sent');
      else await expect(ownCard).toContainText('(SENT TO SPC)');

      // Revoking queue access on the same account also clears its previously loaded rows.
      state.user={...owner,isAdmin:false,isSpcTrader:false};
      await invalidateFixtureAuthority(page,{user:state.user});
      await expect(page.getByRole('complementary',{name:'Your dashboard'})).not.toContainText('Admin');
      if(!await dialog.isVisible())dialog=await openEnquiry(page);
      await expect(dialog.getByRole('button',{name:'Singapore queue',exact:true})).toHaveCount(0);
      await expect(dialog.locator(`[data-commercial-id="${otherId}"]`)).toHaveCount(0);
      await expect(dialog.locator(`[data-commercial-id="${id}"]`)).toBeVisible();
      state.user=owner;await invalidateFixtureAuthority(page,{user:state.user});
      await expect(page.getByRole('complementary',{name:'Your dashboard'})).toContainText('Admin');
      if(!await dialog.isVisible())dialog=await openEnquiry(page);

      // New isolated context shares only the server fixture, never browser storage.
      const device=await browser.newContext(settings);await installStagingCookies(device,base);
      await fixture(device,state.records,state.operations);const second=await device.newPage();
      await second.goto(base,{waitUntil:'domcontentloaded'});const secondDialog=await openEnquiry(second);
      await secondDialog.locator(`[data-commercial-id="${id}"]`).getByRole('button',{name:/^Open /}).click();
      await expect(secondDialog.getByLabel('Vessel',{exact:true})).toHaveValue(reviewedVessel);
      if(width<760) await expect(secondDialog.locator(`[data-commercial-id="${id}"]`)).toHaveAttribute('data-delivery','sent');
      else await expect(secondDialog.locator(`[data-commercial-id="${id}"]`)).toContainText('(SENT TO SPC)');
      await expect(secondDialog.locator(`[data-commercial-id="${otherId}"]`)).toHaveCount(0);
      await device.close();

      const activeCard=dialog.locator('[data-commercial-id="'+id+'"]');
      await backToList(dialog);
      if(width<760)await expect(activeCard.locator('.center-lifecycle')).toHaveCount(0);
      const activeActions=await actionsFor(dialog,activeCard);
      if (width < 760) {
        await expect(dialog.locator('.center-incoming-list h3 [aria-expanded]')).toHaveCount(0);
        const actions = activeActions.locator('.center-lifecycle > button');
        await expect(actions).toHaveText(['AMEND','STEM','LOST','POSTPONE','CANCEL']);
        assert.ok(await actions.evaluateAll(buttons => buttons.every(button => {
          const box = button.getBoundingClientRect();
          return box.height >= 44 && box.width >= 44 && box.x >= 0 && box.right <= innerWidth;
        })), 'All sent actions fit in the vessel detail');
      }
      const amend=activeActions.getByRole('button',{name:'AMEND',exact:true});
      const sendAmendment=dialog.getByRole('button',{name:'SEND AMENDMENT',exact:true});
      const etaField=dialog.getByLabel('ETA',{exact:true});
      const before=state.records.get(id).revision;
      await amend.click();
      await etaField.fill('27 OCT 2026');
      await sendAmendment.click();
      await expect.poll(()=>state.records.get(id).eta).toBe('27 OCT 2026');
      // The next amendment must work without selecting another vessel or reloading.
      await expect(etaField).toBeDisabled();
      await amend.click();
      await expect(etaField).toBeEditable();
      await expect(etaField).toHaveValue('27 OCT 2026');
      await dialog.getByLabel('VLSFO',{exact:true}).fill('475');
      await sendAmendment.click();
      await expect.poll(()=>state.records.get(id).products[0].quantityText).toBe('475');
      await expect(etaField).toBeDisabled();
      const amendments=state.writes.filter(write=>write.action==='amend' && write.id===id);
      assert.deepEqual(amendments.map(w=>w.expectedRevision),[before,before+1]);
      assert.notEqual(amendments[0].requestId,amendments[1].requestId);
      assert.equal(amendments[1].reviewed.eta,'27 OCT 2026');
      await activeActions.getByRole('button',{name:'POSTPONE',exact:true}).click();
      const postpone=page.getByRole('dialog',{name:'POSTPONE ENQUIRY',exact:true});
      await postpone.getByRole('button',{name:'POSTPONE ENQUIRY',exact:true}).click();
      if(width<760) await expect(dialog.locator(".center-queue-new")).toBeVisible();
      if(width>=760) await expect(activeCard).toContainText(/postponed/i);
      const postponed = dialog.getByRole('region', {name:'Postponed enquiries',exact:true});
      await expect(postponed.locator('[data-commercial-id="'+id+'"]')).toHaveCount(1);
      await expect(dialog.getByRole('region', {name:'Sent enquiries',exact:true}).locator('[data-commercial-id="'+id+'"]')).toHaveCount(0);
      assert.ok(await postponed.evaluate(node => node.previousElementSibling?.getAttribute('aria-label') === 'Sent enquiries'));
      await activeCard.scrollIntoViewIfNeeded();
      await shot('postponed');
      await (await actionsFor(dialog,activeCard)).getByRole('button',{name:'REOFFER',exact:true}).click();
      await dialog.getByRole('button',{name:'SEND REOFFER',exact:true}).click();
      await expect((await actionsFor(dialog,activeCard)).getByRole('button',{name:'LOST',exact:true})).toBeVisible();

      await backToList(dialog);
      await expect(postponed).toHaveCount(0);
      await expect(dialog.getByRole('region',{name:'Sent enquiries',exact:true}).locator('[data-commercial-id="'+id+'"]')).toHaveCount(1);
      // A manual autosave can commit before its response is lost. Retry the same receipt.
      await backToList(dialog);
      await dialog.getByRole('button',{name:/^new enquiry$/i,exact:true}).click();
      const manualRaw='MT SYNTHETIC RETRY / SINGAPORE / 3-10TH DEC / VLSFO 230 MTS / LSMGO 40 MTS';
      state.failNext=true;
      await dialog.getByLabel('Raw enquiry',{exact:true}).fill(manualRaw);
      await expect(dialog.getByLabel('ETA',{exact:true})).toHaveValue(/3.*10\s+dec/i);
      await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue('SYNTHETIC RETRY / SG 3 - 10 DEC / VLSFO 230 MT / LSMGO 40 MT');
      await expect(dialog.getByRole('alert')).toContainText(/fetch|load|network|saved/i);
      const uncertain=structuredClone(state.writes.at(-1)),recordCount=state.records.size;
      assert.equal(uncertain.source.inboxId,null);
      await dialog.getByRole('button',{name:'Retry',exact:true}).click();
      const savedDraft=dialog.locator('[data-commercial-id="'+uncertain.id+'"]');
      await backToList(dialog);
      await expect(savedDraft).toBeVisible();
      const sentId='40000000-0000-4000-8000-000000000003';
      const confirmed=structuredClone(state.records.get(id));
      state.records.set(sentId,{...confirmed,id:sentId,vessel:'SAMPLE ECHO',queue:{...confirmed.queue,delivery:'sent'}});
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      const sentQueue=dialog.getByRole('region',{name:'Sent enquiries',exact:true});
      await expect(newQueue.locator(`[data-commercial-id="${uncertain.id}"] strong`)).toHaveText('SYNTHETIC RETRY');
      const sentCard=sentQueue.locator(`[data-commercial-id="${sentId}"]`);
      if(width<760) {
        await expect(sentCard).toHaveAttribute('data-delivery','sent');
        await expect(sentCard.locator('.phone-summary')).toHaveText('SAMPLE ECHO');
      }
      else await expect(sentCard.locator('.center-queue-status')).toHaveText('(SENT TO SPC)');
      await expect(sentCard).not.toContainText('Singapore');
      if (width >= 1440) assert.ok((await sentQueue.boundingBox()).width <= 511, 'Sent list is bounded on wide screens');
      await assertCardText(sentCard, width<760 ? 'SAMPLE ECHO' : 'SAMPLE ECHO (9319466) / SG 27 OCT / VLSFO 475 MT');
      assert.ok(await newQueue.evaluate(node => node.nextElementSibling?.getAttribute('aria-label') === 'Sent enquiries'));
      const actionBoxes=await (await actionsFor(dialog,sentCard)).locator('.center-lifecycle > button').evaluateAll(buttons=>buttons.map(button=>{
        const box=button.getBoundingClientRect(), range=document.createRange();
        range.selectNodeContents(button);const text=range.getBoundingClientRect();
        return {...box.toJSON(),fits:text.left>=box.left && text.right<=box.right};
      }));
      assert.equal(actionBoxes.length,5);
      if (width < 760) {
        assert.ok(actionBoxes.every((box,i) => box.height >= 44 && box.width >= 44 &&
          (!i || box.top >= actionBoxes[i-1].bottom || box.left >= actionBoxes[i-1].right)));
        const lifecycle = dialog.locator('.center-editor-grid .center-lifecycle');
        await expect(lifecycle.locator('button > svg')).toHaveCount(5);
        await lifecycle.scrollIntoViewIfNeeded();
        await expect(lifecycle).toBeInViewport({ratio:1});
        await shot('enquiry-actions');
      }
      const sentBounds=await (width<760?dialog:sentCard).boundingBox();
      assert.ok(sentBounds && actionBoxes.every(box=>box.fits && (width<760 ? box.left>=sentBounds.x && box.right<=sentBounds.x+sentBounds.width : Math.abs(box.y-actionBoxes[0].y)<1)) && actionBoxes.at(-1).right<=sentBounds.x+sentBounds.width, `Five sent actions fit on the same row ${JSON.stringify(actionBoxes)}`);
      await backToList(dialog);
      await sentCard.scrollIntoViewIfNeeded();await shot('new-and-sent');
      state.records.delete(sentId);
      assert.deepEqual(state.writes.at(-1),uncertain,'Retry preserves the exact request body and identities');
      assert.equal(state.records.size,recordCount,'An uncertain manual save cannot create a duplicate');
      const reviewId = '40000000-0000-4000-8000-000000000005';
      state.records.set(reviewId,{...confirmed,id:reviewId,vessel:'SAMPLE REVIEW',queue:{...confirmed.queue,delivery:'manual_review'}});
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      const reviewCard = sentQueue.locator(`[data-commercial-id="${reviewId}"]`);
      await expect(reviewCard.getByRole('button',{name:'REVIEW DELIVERY',exact:true})).toHaveCount(0);
      await reviewCard.getByRole('button',{name:'RESEND',exact:true}).click();
      await expect(reviewCard).toContainText('Queued for WhatsApp');
      await expect(reviewCard.getByRole('button',{name:'RESEND',exact:true})).toHaveCount(0);
      assert.equal(state.writes.at(-1).action,'resend-unconfirmed');
      state.records.delete(reviewId);
      await (await actionsFor(dialog,savedDraft)).getByRole('button',{name:width<760?'CANCEL ENQUIRY':'CANCEL',exact:true}).click();
      const cancel=page.getByRole('dialog',{name:'CANCEL ENQUIRY',exact:true});
      await cancel.getByRole('button',{name:'CANCEL ENQUIRY',exact:true}).click();
      await expect(savedDraft).toHaveCount(0);
      assert.equal(state.records.get(uncertain.id).outcome,'cancelled');
      await mobileNew(dialog);
      const fresh=dialog.getByLabel('Raw enquiry',{exact:true});
      await expect(fresh).toHaveValue('');
      await expect(fresh).toBeEditable();
      await expect(standard).toHaveValue('');
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('');
      await expect(reminders).toBeVisible();
      await expect(reminders).toHaveText('Overview');

      await backToList(dialog);
      // A pre-fix saved draft has automatic vessel and port errors plus a real edit.
      const legacyId = '40000000-0000-4000-8000-000000000007';
      const legacyRaw = 'NAME OF VESSEL : SYNTHETIC SKY HANA\nBUNKERING POINT : SINGAPORE\nETA : 11–13TH DEC\nBUNKER GRADE & SUPPLY QUANTITY : MGO 40.00MT / VLSFO 90.00MT';
      const originalFields = { vessel:'BUNKERING POINT : SINGAPORE', imo:'', portText:'', buyerText:'', eta:'11 - 13 dec', hsfo:'', vlsfo:'90', lsmgo:'40', remarks:'' };
      const originalFormat = 'BUNKERING POINT : SINGAPORE / [CONFIRM PORT] 11 - 13 DEC / VLSFO 90 MT / LSMGO 40 MT';
      const stamp = '2026-12-03T08:00:00Z';
      const products = [{grade:'VLSFO',quantityText:'95'},{grade:'LSMGO',quantityText:'40'}];
      const source = { rawText:legacyRaw + '\nPLEASE ADVISE AVAILABILITY', parserVersion:'older-eco-parser', inboxId:null,
        parsed:{fields:originalFields,standardText:originalFormat,warnings:['Select the delivery port.'],rmk:false,viscosity:[]} };
      state.records.set(legacyId, { id:legacyId, ownerId:owner.id, ownerName:owner.displayName, reference:'ECO-0007',
        revision:1, status:'draft', vessel:originalFields.vessel, imo:'', eta:originalFields.eta, products, port:null, queue:null,
        source, workingText:legacyRaw, createdAt:stamp, updatedAt:stamp, confirmedAt:null,
        reviewed:{vessel:originalFields.vessel,imo:'',portId:null,buyerText:null,buyerId:null,eta:originalFields.eta,products,
          remarks:'MANUAL NOTE',rmk:false,viscosity:[],formattedText:originalFormat.replace('90 MT','95 MT'),warnings:source.parsed.warnings} });
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await dialog.locator('[data-commercial-id="'+legacyId+'"]').getByRole('button',{name:/^Open /}).click();
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue(originalFields.vessel);
      await expect(dialog.locator('.enquiry-review')).toContainText('IMO is missing.');
      const fix = dialog.getByRole('button',{name:'AI FIX',exact:true});
      state.suggestions = [{field:'portText',value:'Rotterdam',evidence:'Rotterdam'}];
      await fix.click();
      await expect(page.getByText('No applicable changes.', { exact: false })).toBeVisible();
      state.suggestions = [
        {field:'vessel',value:'SYNTHETIC SKY HANA',evidence:'SYNTHETIC SKY HANA'},
        {field:'portText',value:'Singapore',evidence:'SINGAPORE'},
        {field:'vlsfo',value:'90',evidence:'VLSFO 90.00MT'},
        {field:'imo',value:'9310226',vessel:'SYNTHETIC SKY HANA',evidence:'Synthetic public citation',sourceUrl:'https://www.vesselfinder.com/vessels/details/9310226'},
      ];
      await fix.click();
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('SYNTHETIC SKY HANA');
      await expect(dialog.getByLabel('Port',{exact:true})).toHaveValue(/singapore/i);
      await expect(dialog.getByLabel('VLSFO',{exact:true})).toHaveValue('95');
      await shot('saved-draft-ai-fix');
      await expect(dialog.getByRole('textbox',{name:'Remarks',exact:true})).toHaveValue('MANUAL NOTE');
      await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue('SYNTHETIC SKY HANA / SG 11 - 13 DEC / VLSFO 95 MT / LSMGO 40 MT / MANUAL NOTE');
      await expect(dialog.getByLabel('IMO',{exact:true})).toHaveValue('');
      await expect(dialog.getByRole('button',{name:'Send to SPC',exact:true})).toBeDisabled();
      await expect(dialog.locator('.enquiry-imo-review')).toContainText('PLEASE DOUBLE-CHECK IMO 9310226.');
      await expect(dialog.locator('.enquiry-imo-review').getByRole('link',{name:'SOURCE'})).toHaveAttribute('href','https://www.vesselfinder.com/vessels/details/9310226');
      await dialog.getByRole('button',{name:'CONFIRM IMO',exact:true}).click();
      await expect(dialog.getByLabel('IMO',{exact:true})).toHaveValue('9310226');
      await expect.poll(()=>state.records.get(legacyId).reviewed.portId).toBe(sg.id);
      assert.deepEqual(state.records.get(legacyId).source, source);
      assert.equal(state.records.get(legacyId).status, 'draft');

      await backToList(dialog);
      await dialog.getByRole('button',{name:/^new enquiry$/i,exact:true}).click();
      const typo = 'SYNTHETIC SHIP / 9319466 / ETA SINGAPROE ETA : 18TH~29TH/DEC IAGW / LS180CST 38MT / LSMGO 8.5MT';
      await rawInput.fill(typo);
      await expect(standard).toHaveValue(/\[CONFIRM PORT\] 18 - 29 DEC/);
      await expandEnquiry(dialog,'Remarks');
      await finalSpec.click();
      state.suggestions = [{field:'portText',value:'singaproe',evidence:'singaproe'}];
      await fix.click();
      await expect(port).toHaveValue(/singapore/i);
      await expect(standard).toHaveValue(/SG 18 - 29 DEC \/ VLSFO \*180CST MAX\* 38 MT \/ LSMGO 8\.5 MT/);
      await expect(rawInput).toHaveValue(typo);
      await expect(dialog.getByRole('button',{name:'Send to SPC',exact:true})).toBeEnabled();
      await shot('port-ai');
      const unknown = typo.replace('SINGAPROE','UNKNOWN');
      await rawInput.fill(unknown);
      await expect(standard).toHaveValue(/\[CONFIRM PORT\]/);
      await port.click();
      await expect(dialog.getByRole('option',{name:/singapore/i})).toHaveCount(1);
      await port.fill('Singapore');
      await port.press('Tab');
      await expect(standard).toHaveValue(/SG 18 - 29 DEC/);
      await expect(rawInput).toHaveValue(unknown);
      await expect.poll(()=>[...state.records.values()].some(item=>item.workingText===unknown && item.reviewed?.portId===sg.id)).toBe(true);

      // A late old-owner detail response must not repopulate the next account's UI.
      let releaseDetail,detailStarted=false;
      state.holdDetail=()=>{detailStarted=true;return new Promise(resolve=>{releaseDetail=resolve;});};
      await backToList(dialog);
      await dialog.locator(`[data-commercial-id="${id}"]`).getByRole('button',{name:/^Open /}).click();
      await expect.poll(()=>detailStarted).toBe(true);
      state.user=other;await invalidateFixtureAuthority(page,{user:state.user});
      await expect(page.getByRole('complementary',{name:'Your dashboard'})).toContainText('OTHER TRADER');
      dialog=await openEnquiry(page);
      await expect(dialog.locator(`[data-commercial-id="${otherId}"]`)).toBeVisible();
      await expect(dialog.locator(`[data-commercial-id="${id}"]`)).toHaveCount(0);
      releaseDetail();
      await expect(dialog.getByLabel('Raw enquiry',{exact:true})).toHaveValue('');
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('');

      state.user=other;await page.reload({waitUntil:'domcontentloaded'});dialog=await openEnquiry(page);
      await expect(dialog.getByRole('button',{name:'Singapore queue',exact:true})).toHaveCount(0);
      await expect(dialog.locator(`[data-commercial-id="${id}"]`)).toHaveCount(0);
      await expect(dialog.locator(`[data-commercial-id="${otherId}"]`)).toBeVisible();
      state.user=owner;
      await page.reload({waitUntil:'domcontentloaded'});
      await activateTestWorkspace(page);
      const beforeTest=state.calls.length;dialog=await openEnquiry(page);await expect(dialog.getByRole('button',{name:'Save draft',exact:true})).toHaveCount(0);
      await expect(dialog.locator('[data-commercial-id]')).toHaveCount(0);assert.equal(state.calls.length,beforeTest);
      await dialog.getByRole('button',{name:'Close workspace',exact:true}).click();
      await page.locator('.home-display-controls').getByRole('button',{name:'Test data',exact:true}).click();
      dialog=await openEnquiry(page);
      await (await actionsFor(dialog,dialog.locator('[data-commercial-id="'+id+'"]'))).getByRole('button',{name:'LOST',exact:true}).click();
      const loss=page.getByRole('dialog',{name:'LOST ENQUIRY',exact:true});
      await loss.getByRole('combobox',{name:'LOST REASON',exact:true}).selectOption('NOT TIMELY OFFERED');
      await loss.getByRole('button',{name:'SAVE',exact:true}).click();
      await expect(dialog.locator('[data-commercial-id="'+id+'"]')).toHaveCount(0);
      assert.equal(state.records.get(id).lostReason,'NOT TIMELY OFFERED');
      const peerId='40000000-0000-4000-8000-000000000005';
      state.records.set(peerId,{...state.records.get(id),id:peerId,ownerId:other.id,ownerName:other.displayName,vessel:'SYNTHETIC PEER'});
      await dialog.getByRole('button',{name:'Close workspace',exact:true}).click();
      const navigation=page.getByRole('navigation',{name:'Workspace navigation'});
      const trading=navigation.getByRole('button',{name:'Trading',exact:true});
      if(await trading.getAttribute('aria-expanded')!=='true')await trading.click();
      await navigation.getByRole('button',{name:'Lost Records',exact:true}).click();
      const lostRecords=page.getByRole('dialog',{name:'Lost Records',exact:true});
      await expect(lostRecords.locator('[data-record-id="'+id+'"]')).toContainText('NOT TIMELY OFFERED');
      await expect(lostRecords.locator('[data-record-id="'+id+'"] button')).toHaveCount(1);
      assert.ok(await lostRecords.getByRole('textbox',{name:'Search records'}).evaluate(input=>{
        const field=input.getBoundingClientRect();
        const icon=input.closest('label').querySelector('svg').getBoundingClientRect();
        const grid=input.closest('.record-sheet').querySelector('.record-sheet__grid').getBoundingClientRect();
        return icon.top>=field.top && icon.bottom<=field.bottom && field.bottom<=grid.top;
      }), 'The complete search input and its icon must fit above the lost records table');
      const peerRow=lostRecords.locator('[data-record-id="'+peerId+'"]');
      await expect(peerRow).toContainText('SYNTHETIC PEER');
      await expect(peerRow.locator('button,a')).toHaveCount(0);
      assert.ok(await lostRecords.locator('.record-sheet__grid').evaluate(grid=>{
        const row=grid.querySelector('tbody tr:last-child');
        return getComputedStyle(grid).borderBottomWidth==='1px' &&
          Math.abs(row.getBoundingClientRect().bottom-grid.getBoundingClientRect().top-grid.clientHeight-1)<2 &&
          [...row.children].every((td,i)=>getComputedStyle(td).borderRightWidth===(i===9?'0px':'1px')
            && getComputedStyle(td).borderBottomWidth==='0px' && getComputedStyle(td).boxShadow==='none');
      }),'The frame and cells must share a single bottom and side rule');
      await shot('lost-grid');

      state.user=null;await page.reload({waitUntil:'domcontentloaded'});await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible();
      assert.deepEqual(errors,[]);results.push({engine,width,theme,ok:true});console.log(`PASS ${engine} ${width} ${theme}`);
    }catch(error){await shot('failure').catch(()=>{});throw error;}finally{await context.close();}
  }}finally{await browser.close();}
}
await writeFile(resolve(out,'results.json'),JSON.stringify({base,results,scope:'Hosted/local UI with synthetic API fixture. Automatic drafts/idempotent retry/conflict/reload/device/late account response/permission revocation, long-name text bounds, owner-only queue and owner/TEST boundaries. Actual API/database verification is separate.'},null,2));
