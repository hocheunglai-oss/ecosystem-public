import { mobileNew, expandEnquiry } from './fixtures/mobile-enquiry.mjs';
import { activateTestWorkspace } from './fixtures/test-workspace.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, webkit, expect } from '@playwright/test';
import { installStagingCookies } from './fixtures/protection-cookies.mjs';
const base = process.env.ECO_PARSER_UI_ORIGIN || 'http://127.0.0.1:4392';
const out = resolve(process.env.ECO_PARSER_UI_OUTPUT || 'output/parser-service-ui');
await mkdir(out, { recursive: true });
const user = { capabilities: { appearancePreview: true, testWorkspace: true }, id:'10000000-0000-4000-8000-000000000001',email:'owner@example.test',displayName:'SAMPLE TRADER',officeId:'HONG KONG',officeName:'HONG KONG',isAdmin:true,isSpcTrader:true,isManager:false,isActive:true,activated:true,passwordChangeSuggested:false,revision:1 };
const generation = '30000000-0000-4000-8000-000000000001';
const raw = 'VESSEL: ALPHA\nPORT: SINGAPORE\nETA: 15 OCT 2026\nVLSFO: 450 MT\nNEED COQ PLEASE';
const results=[];
async function mocks(context) {
  const state={reports:[],fixes:[],imports:[],reportAttempts:[],loseReportReceipt:false,pending:null,delay:false,fail:false,signedIn:true};
  await context.route('**/api/**', async route=>{
    const req=route.request(),url=new URL(req.url()),body=req.method()==='POST'?req.postDataJSON():null;
    if(url.pathname==='/api/access/session')return route.fulfill(state.signedIn?{json:{user}}:{status:401,json:{message:'Sign in required.'}});
    if(url.pathname==='/api/access/logout'){state.signedIn=false;return route.fulfill({json:{ok:true}});}
    if(url.pathname==='/api/enquiries/inbox'){assert.equal(req.headers()['x-eco-data-mode'],'live');return route.fulfill({json:{items:[],nextCursor:null,unreadCount:0}});}
    if(url.pathname==='/api/enquiries/test-policy')return route.fulfill({json:{enabled:true,generation}});
    if(url.pathname==='/api/parser/fix'){
      state.fixes.push(body);
      if(state.fail)return route.fulfill({status:503,json:{message:'AI suggestions are unavailable. Your enquiry is unchanged.',operationState:'failed'}});
      const result={requestId:body.requestId,sourceRevision:body.sourceRevision,sourceHash:'a'.repeat(64),parserVersion:body.parserVersion,model:'synthetic-ui-model',suggestions:[{field:'vessel',value:'ALPHA CORRECTED',evidence:'ALPHA'},{field:'remarks',value:'UNWANTED AI REMARK',evidence:'NEED COQ PLEASE'},{field:'vlsfo',value:'475',evidence:'450 MT'},{field:'eta',value:'31 April 2026',evidence:'15 OCT 2026'}],warnings:[]};
      if(state.delay){state.pending=()=>route.fulfill({json:result});return;}
      return route.fulfill({json:result});
    }
    if(url.pathname==='/api/parser/reports'){
      if (body) {
        state.reportAttempts.push(body.requestId);
        let item = state.reports.find(report => report.requestId === body.requestId);
        if (!item) {
          item = { ...body, id: '40000000-0000-4000-8000-' + String(state.reports.length + 1).padStart(12,'0'), createdAt: '2026-10-15T10:00:00Z', createdBy: user.id };
          state.reports.push(item);
        }
        if (state.loseReportReceipt) {
          state.loseReportReceipt = false;
          return route.fulfill({ json: {} });
        }
        return route.fulfill({ json: { id: item.id, createdAt: item.createdAt } });
      }
      return route.fulfill({json:{items:state.reports.filter(item=>item.dataMode===url.searchParams.get('dataMode')),nextCursor:null}});
    }
    if(url.pathname.startsWith('/api/admin/imports/')&&body)state.imports.push(body);
    if(url.pathname.startsWith('/api/access/'))return route.fulfill({json:{requests:[],users:[user],offices:[{id:'HONG KONG',name:'HONG KONG'}]}});
    if(url.pathname.startsWith('/api/profile-tabs/'))return route.fulfill({json:{target:{kind:url.searchParams.get('kind'),id:url.searchParams.get('id')},shared:{revision:0,tabs:[]},private:{revision:0,tabs:[]}}});
    return route.fulfill({json:{count:0,items:[],nextCursor:null,page:1,pageSize:100,total:0,periodStart:'2026-10-09T00:00:00Z',periodEnd:'2026-10-16T00:00:00Z',timeZone:'Asia/Hong_Kong',source:'shared-feedback'}});
  });
  return state;
}
async function openEnquiry(page){const nav=page.getByRole('navigation',{name:'Workspace navigation'}),group=nav.getByRole('button',{name:'Trading',exact:true});if(await group.getAttribute('aria-expanded')!=='true')await group.click();await nav.getByRole('button',{name:'Enquiries',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Enquiries',exact:true});await expect(dialog).toBeVisible();return dialog;}
for(const [engine,kind] of [['chromium',chromium],['webkit',webkit]]){
  if(process.env.ECO_TEST_ENGINE&&process.env.ECO_TEST_ENGINE!==engine)continue;
  const browser=await kind.launch({headless:true});
  try{for(const width of [1440,320,390])for(const theme of ['light','dark']){
    if(process.env.ECO_TEST_WIDTH&&Number(process.env.ECO_TEST_WIDTH)!==width||process.env.ECO_TEST_THEME&&process.env.ECO_TEST_THEME!==theme)continue;
    const context=await browser.newContext({viewport:{width,height:width===1440?1000:844},isMobile:width!==1440,hasTouch:width!==1440,reducedMotion:'reduce',colorScheme:theme});
    await installStagingCookies(context,base);
    const state=await mocks(context),page=await context.newPage(),errors=[];
    page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error'&&!/401.*Unauthorized/.test(message.text())&&!(state.fail&&/503.*Service Unavailable/.test(message.text())))errors.push(message.text());});
    await page.addInitScript(theme=>localStorage.setItem('ecosystem.theme.v1',theme),theme);
    const shot=name=>page.screenshot({path:resolve(out,`${engine}-${width}-${theme}-${name}.png`),animations:'disabled',fullPage:true,timeout:30000});
    try{
      await page.clock.setFixedTime(new Date('2026-12-04T02:00:00Z'));
      await page.goto(base,{waitUntil:'domcontentloaded'});
      await activateTestWorkspace(page);
      const dialog=await openEnquiry(page);
      await mobileNew(dialog);
      await expect(dialog.getByRole('button',{name:'CHECK IMO',exact:true})).toBeDisabled();
      const eta=dialog.getByLabel('ETA',{exact:true});
      const standard=dialog.getByLabel('Standard format',{exact:true});
      await dialog.getByLabel('Raw enquiry',{exact:true}).fill('SYNTHETIC STAR / 9319466 / ETA 8TH JAN SIGNAPORE / LSMGO 200MTS');
      await expect(eta).toHaveValue('8 JAN 2027');
      await expect(standard).toHaveJSProperty('readOnly',true);
      await eta.fill('8 - 13 JAN');
      await eta.blur();
      await expect(eta).toHaveValue('8 - 13 JAN 2027');
      await expect(standard).toHaveValue(/SG 8 - 13 JAN \/ LSMGO 200 MT/);
      await eta.scrollIntoViewIfNeeded();
      await shot('eta-preview');
      await dialog.getByLabel('Raw enquiry',{exact:true}).fill('Vessel: SAMPLE MARINER\nPort: Singapore\nDATE : 30 DEC–05 JAN, 2027\nVLSFO: 500 MT');
      await expect(eta).toHaveValue('30 DEC 2026 - 5 JAN 2027');
      await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue('SAMPLE MARINER / SG 30 DEC - 5 JAN / VLSFO 500 MT');
      await dialog.getByLabel('Raw enquiry',{exact:true}).fill('Sent: 8 Dec 2026 09:00\nVessel: SAMPLE MARINER\nPort: Singapore\nETA\n25 DEC 2026 - 10 JAN 2027\nVLSFO: 500 MT');
      await expect(eta).toHaveValue('25 DEC 2026 - 10 JAN 2027');
      await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue('SAMPLE MARINER / SG 25 DEC - 10 JAN / VLSFO 500 MT');
      await eta.fill('13 DEC 2026–15 DEC');
      await eta.blur();
      await expect(eta).toHaveValue('13 - 15 DEC 2026');
      await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue('SAMPLE MARINER / SG 13 - 15 DEC / VLSFO 500 MT');
      await eta.fill('9DEC');
      await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue('SAMPLE MARINER / SG 9 DEC / VLSFO 500 MT');
      await eta.blur();
      await expect(eta).toHaveValue('9 DEC 2026');
      await expect(dialog.locator('.enquiry-review')).toContainText('IMO is missing.');
      await dialog.getByLabel('Raw enquiry',{exact:true}).fill('SYNTHETIC VOYAGER\nSINGAPORE 9/12/26\n\n120MT VLSFO RMG380 2017 MAX SULPHUR 0.5%');
      await expect(eta).toHaveValue('9 DEC 2026');
      await expect(dialog.getByLabel('Standard format',{exact:true})).toHaveValue('SYNTHETIC VOYAGER / SG 9 DEC / VLSFO 120 MT');
      await expect(dialog.locator('.enquiry-review')).not.toContainText(/ambiguous|120 spotted/i);
      await dialog.getByLabel('Raw enquiry',{exact:true}).fill('VESSEL: CAUTION TEST\nIMO: 9074729\nPORT: SINGAPORE\nETA: 20 OCT 2026\nRMK: 300 MT\nVLSFO: 500 MT 120 CST MAX / 180 CST MAX\nLSMGO: 40 CBM');
      const caution=dialog.locator('.enquiry-review');await expect(caution.getByRole('list')).toBeVisible();
      await expect(caution).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      await expect(caution.getByRole('listitem').first()).toHaveCSS('font-size','14px');
      await expect(caution.getByRole('listitem').first()).toHaveCSS('color', theme==='dark' ? 'rgb(255, 180, 192)' : 'rgb(164, 47, 59)');
      for(const term of ['RMK','120','180','CBM'])await expect(caution).toContainText(term);
      const lookup=dialog.getByRole('link',{name:'CHECK IMO',exact:true});
      await expect(lookup).toHaveAttribute('href','https://www.google.com/search?q=CAUTION%20TEST%20IMO%209074729');
      await expect(lookup).toHaveAttribute('target','_blank');await expect(lookup).toHaveAttribute('rel','noopener noreferrer');
      await lookup.scrollIntoViewIfNeeded();await shot('imo-lookup');await caution.scrollIntoViewIfNeeded();await shot('source-cautions');
      await expect(dialog.getByLabel('LSMGO',{exact:true})).toHaveValue('');
      await expandEnquiry(dialog, 'Remarks');
      await dialog.getByRole('textbox',{name:'Remarks',exact:true}).fill('MANUAL SOURCE NOTE');
      await dialog.getByLabel('VLSFO',{exact:true}).fill('500');
      const ai = dialog.getByRole('button',{name:'AI FIX',exact:true});
      if (width < 760) {
        const bar = dialog.locator('.center-command-bar'), editor = dialog.locator('.center-editor-grid');
        const position = await bar.boundingBox(), frame = await dialog.boundingBox();
        assert.ok(Math.abs(frame.y + frame.height - position.y - position.height) < 3);
        for (const edge of ['start','end']) {
          await editor.evaluate((node,side) => { node.scrollTop = side === 'start' ? 0 : node.scrollHeight; },edge);
          assert.deepEqual(await bar.boundingBox(),position);
        }
        await ai.tap();
      } else await ai.click();
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('ALPHA CORRECTED');
      await expect(dialog.getByLabel('VLSFO',{exact:true})).toHaveValue('500');
      await expect(eta).toHaveValue('20 OCT 2026');
      for(const term of ['RMK','120','180','CBM'])await expect(caution).toContainText(term);
      await expect(dialog.getByLabel('LSMGO',{exact:true})).toHaveValue('');await expect(dialog.getByRole('textbox',{name:'Remarks',exact:true})).toHaveValue('MANUAL SOURCE NOTE');
      await dialog.getByLabel('Raw enquiry',{exact:true}).fill(raw);await expect(caution).not.toHaveAttribute('open','');
      await expect(lookup).toHaveAttribute('href','https://www.google.com/search?q=ALPHA%20vessel%20IMO');await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('ALPHA');
      await dialog.getByLabel('Vessel',{exact:true}).fill('MANUAL VESSEL');
      await dialog.getByRole('textbox',{name:'Remarks',exact:true}).fill('COQ REQUIRED');
      await dialog.getByRole('button',{name:'AI FIX',exact:true}).click();
      await expect(dialog.getByLabel('VLSFO',{exact:true})).toHaveValue('475');
      const initialAiRequestId=state.fixes.at(-1).requestId;
      await shot('ai-fixed');
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('MANUAL VESSEL');await expect(dialog.getByRole('textbox',{name:'Remarks',exact:true})).toHaveValue('COQ REQUIRED');await expect(eta).toHaveValue('15 OCT 2026');
      const report = dialog.getByRole('button', { name: 'REPORT', exact: true });
      const reported = dialog.getByRole('button', { name: 'REPORTED', exact: true });
      async function fileReport(count) {
        await report.click();
        await expect(reported).toBeDisabled();
        assert.equal(state.reports.length, count);
        await expect(page.getByRole('dialog', { name: /parser report/i })).toHaveCount(0);
      }
      state.loseReportReceipt = true;
      await report.click();
      await expect(report).toBeEnabled();
      await expect(page.getByText('Parser report could not be confirmed. Try again.', { exact: true })).toBeVisible();
      await fileReport(1);
      assert.deepEqual(state.reportAttempts, [state.reports[0].requestId, state.reports[0].requestId]);
      assert.equal(state.reports[0].notes, '');
      await shot('reported');
      assert.equal(state.reports[0].rawText,raw);assert.equal(state.reports[0].corrected.vessel,'MANUAL VESSEL');assert.equal(state.reports[0].parsed.vessel,'ALPHA');assert.equal(state.reports[0].dataMode,'test');assert.equal(state.reports[0].generation,generation);assert.equal(state.reports[0].aiRequestId,initialAiRequestId);
      assert.equal(state.reports[0].capture.original.fields.vessel,'ALPHA');assert.equal(state.reports[0].capture.submitted.fields.vessel,'MANUAL VESSEL');assert.equal(state.reports[0].capture.original.fields.remarks,'');assert.equal(state.reports[0].capture.submitted.fields.remarks,'COQ REQUIRED');assert.equal(state.reports[0].capture.parseOrigin,'initial');assert.match(state.reports[0].capture.originalRevision,/^[a-f0-9-]{36}$/i);
      state.delay=true;
      await dialog.getByRole('button',{name:'AI FIX',exact:true}).click();await expect.poll(()=>Boolean(state.pending)).toBe(true);
      await expect(dialog.getByRole('button',{name:/^REPORT(?:ED)?$/i})).toBeDisabled();
      await dialog.getByRole('textbox',{name:'Remarks',exact:true}).fill('MANUAL DURING REQUEST');await state.pending();state.pending=null;
      await expect(dialog.getByRole('button',{name:'AI FIX',exact:true})).toBeEnabled();await expect(dialog.getByRole('textbox',{name:'Remarks',exact:true})).toHaveValue('MANUAL DURING REQUEST');
      await fileReport(2);
      assert.equal(state.reports[1].aiRequestId,state.fixes.at(-1).requestId,'Settled delayed AI is linked before reporting');
      await dialog.getByRole('button',{name:'AI FIX',exact:true}).click();await expect.poll(()=>Boolean(state.pending)).toBe(true);
      const changed=raw.replace('ALPHA','BETA');await dialog.getByLabel('Raw enquiry',{exact:true}).fill(changed);await state.pending();state.pending=null;
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('BETA');
      await fileReport(3);assert.equal(state.reports[2].aiRequestId,undefined,'Changed source must not link an old AI receipt');
      state.delay=false;
      await dialog.getByRole('button',{name:'AI FIX',exact:true}).click();
      await expect(dialog.getByLabel('Vessel',{exact:true})).toHaveValue('ALPHA CORRECTED');
      await fileReport(4);
      assert.equal(state.reports[3].aiRequestId,state.fixes.at(-1).requestId,'Applied AI remains part of report evidence');
      assert.equal(state.reports[3].capture.original.fields.vessel,'BETA');assert.equal(state.reports[3].corrected.remarks,'');
      state.fail=true;await dialog.getByRole('textbox',{name:'Remarks',exact:true}).fill('REVIEW FAILURE');
      await dialog.getByRole('button',{name:'AI FIX',exact:true}).click();await expect(dialog.getByRole('alert')).toContainText('AI suggestions are unavailable');
      await fileReport(5);
      assert.equal(state.reports[4].aiRequestId,state.fixes.at(-1).requestId,'Failed AI receipt remains inspectable');
      state.fail=false;

      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No page overflow');await shot('enquiry');
      await dialog.getByRole('combobox',{name:'Buyer',exact:true}).fill('ASTER');await dialog.getByRole('option',{name:'ASTER OCEAN NAVIGATION PTE LTD',exact:true}).click();
      const confirm = dialog.getByRole('button',{name:'Confirm',exact:true});
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel('IMO',{exact:true}).fill('9319466');
      await confirm.click();await expect(page.getByRole('status')).toHaveText('Enquiry confirmed.');assert.deepEqual(state.imports,[],'Test confirmation must not attempt a shared import write');
      await page.getByRole('button',{name:'Close workspace',exact:true}).click();
      await page.getByRole('button',{name:'Settings',exact:true}).click();
      await page.getByRole('navigation',{name:'Settings',exact:true}).getByRole('button',{name:'Parser Reports',exact:true}).click();
      const reports=page.getByRole('region',{name:'Parser reports',exact:true});await expect(reports.getByRole('button',{name:/MANUAL VESSEL/}).first()).toBeVisible();await reports.getByRole('button',{name:/MANUAL VESSEL/}).first().click();
      const detail=page.getByRole('complementary',{name:'Parser report details',exact:true});await expect(detail.getByRole('textbox', { name: 'RAW ENQUIRY', exact: true })).toHaveValue(raw);await expect(detail.getByRole('textbox', { name: 'CORRECT VERSION', exact: true })).toHaveValue(/MANUAL VESSEL/);await shot('reports');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No report page overflow');
      await page.getByRole('dialog',{name:'REVIEW PARSER REPORT',exact:true}).getByRole('button',{name:'Close dialog',exact:true}).click();
      await page.getByRole('button',{name:'Close workspace',exact:true}).click();await page.getByRole('button',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'AI FIX',exact:true})).toHaveCount(0);await expect(page.getByRole('region',{name:'Parser reports',exact:true})).toHaveCount(0);await shot('signed-out');assert.deepEqual(errors,[]);
      results.push({engine,width,theme,passed:true,checks:['source cautions retained after AI apply','manual protection reset on new raw','report blocked until AI settled','manual fields','validated apply','explicit apply','stale field result','stale source result','report lineage','admin report review']});console.log(`PASS ${engine} ${width} ${theme}`);
    }catch(error){await shot('failure').catch(()=>{});throw error;}finally{await context.close();}
  }}finally{await browser.close();}
}
await writeFile(resolve(out,'results.json'),JSON.stringify({results},null,2));
