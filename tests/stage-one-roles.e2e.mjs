import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { chromium, webkit, expect } from '@playwright/test';
import { invalidateFixtureAuthority } from './fixtures/authority-transition.mjs';
import { installStagingCookies } from './fixtures/protection-cookies.mjs';

const base = process.env.ECO_STAGE_ONE_UI_ORIGIN || 'http://127.0.0.1:4286';
const out = resolve(process.env.ECO_STAGE_ONE_UI_OUTPUT || 'output/stage-one-roles');
const owner = {
  id: '10000000-0000-4000-8000-000000000001', displayName: 'SYNTHETIC OWNER', email: 'owner@example.test',
  officeId: 'hk', officeName: 'HONG KONG', isAdmin: true, isActive: true, activated: true,
  isSpcTrader: false, isManager: false, passwordChangeSuggested: false, revision: 1,
};
const offices = [{id:'hk',name:'HONG KONG'}, {id:'sg',name:'SINGAPORE'}, {id:'CREDIT',name:'CREDIT'}];
const roles = [
  ['trader','Normal trader','sg'], ['spc-trader','SPC Trader','sg'], ['manager','Manager','sg'],
  ['credit','Credit','CREDIT'], ['manager','Credit Manager','CREDIT'],
];
const group = 'Synthetic Route – Mixed Case And A Long Group Name For Mobile';
const cases = [];
const queueRow = { id:'10000000-0000-4000-8000-000000000099', ownerId:owner.id, ownerName:owner.displayName,
  reference:'ECO-00001234', revision:1, status:'confirmed', vessel:'SHARED SYNTHETIC QUEUE', imo:'', eta:'3 DEC',
  createdAt:'2026-11-26T00:00:00Z', updatedAt:'2026-11-26T00:00:00Z', confirmedAt:'2026-11-26T00:00:00Z',
  products:[{grade:'VLSFO',quantityText:'300'}], port:null, queue:{status:'awaiting_connection',queuedAt:'2026-11-26T00:00:00Z'} };
await mkdir(out,{recursive:true});

for (const [engine, browserType] of [['chromium',chromium],['webkit',webkit]]) {
  if (process.env.ECO_TEST_ENGINE && process.env.ECO_TEST_ENGINE !== engine) continue;
  const browser = await browserType.launch({ headless: true });
  try {
    for (const width of [1440,320,390]) for (const theme of ['light','dark']) {
      if (process.env.ECO_TEST_WIDTH && Number(process.env.ECO_TEST_WIDTH) !== width || process.env.ECO_TEST_THEME && process.env.ECO_TEST_THEME !== theme) continue;
      const context = await browser.newContext({ viewport:{ width,height:920 }, isMobile:width<760, hasTouch:width<760, reducedMotion:'reduce' });
      const page = await context.newPage();
      const problems = [];
      page.on('pageerror', error => problems.push(error.message));
      let actor = null, preview = null, privateReads = 0, queueReads = 0;
      let storeId = null, latest = '1.10.0';
      const member = {...owner, id:'10000000-0000-4000-8000-000000000019', displayName:'SYNTHETIC MEMBER',
        email:'member@example.test', officeId:'CREDIT', officeName:'CREDIT', isAdmin:false};
      await installStagingCookies(context,base);
      await context.addInitScript(value=>localStorage.setItem('ecosystem.theme.v1',value),theme);
      await context.route('**/api/**', route => {
        const req = route.request(), url = new URL(req.url()), path = url.pathname;
        const respond = json => route.fulfill({json});
        if (path === '/api/access/session') return actor ? respond({user:actor,preview}) : route.fulfill({status:401,json:{message:'Sign in required.'}});
        if (path === '/api/access/preview/options') return respond({offices});
        if (path === '/api/access/preview') {
          const input=req.postDataJSON();
          preview={...input,officeName:offices.find(office=>office.id===input.officeId)?.name,readOnly:true};
          return respond({user:actor,preview});
        }
        if (path === '/api/access/preview/end') { preview=null; return respond({user:actor,preview}); }
        if (path === '/api/access/users') {
          assert.equal(preview,null);
          if (req.method()==='GET') return respond({users:[actor,member],offices});
          const input=req.postDataJSON();
          assert.equal(input.id,member.id);
          assert.equal(input.officeId,'CREDIT');
          assert.equal(input.isManager,true);
          assert.ok(!input.isAdmin && !input.isSpcTrader);
          member.isManager=true;
          return respond({user:member});
        }
        if (path === '/api/access/phone-requests') return respond({requests:[]});
        if (path === '/api/access/spc-speed-board') {
          assert.equal(url.search, '?status=1');
          assert.equal(preview, null);
          assert.ok(actor?.isSpcTrader);
          return respond({ latest, storeId });
        }
        if (path === '/api/enquiries/dispatcher') {
          assert.equal(req.method(),'GET'); assert.equal(preview,null);
          privateReads++;
          return respond({routes:[{centre:'singapore',groupName:actor.isAdmin?group:'Synthetic Member Group',canConnect:actor.isAdmin,connected:false}]});
        }
        if (path === '/api/enquiries/test-policy') return respond({enabled:false,generation:''});
        if (path === '/api/enquiries/records') {
          assert.equal(preview,null);
          assert.equal(url.searchParams.get('scope'),'workbench');
          queueReads++;
          return respond({items:[{...queueRow,ownerId:actor.id,ownerName:actor.displayName,vessel:actor.displayName+' VESSEL'}],nextCursor:null});
        }
        if (path === '/api/enquiries/inbox') return respond({items:[],nextCursor:null,unreadCount:0});
        if (path.startsWith('/api/admin/')) return respond({items:[],count:0,nextCursor:null});
        return route.fulfill({status:404,json:{message:'No synthetic data.'}});
      });
      const shot = async name => {
        await page.screenshot({path:`${out}/${engine}-${width}-${theme}-${name}.png`,fullPage:true});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflows');
      };
      const close = () => page.getByRole('button',{name:'Close workspace',exact:true}).click();
      const details = async () => {
        await page.getByRole('button',{name:'Settings',exact:true}).click();
        const dialog=page.getByRole('dialog',{name:'Settings',exact:true});
        await dialog.getByRole('button',{name:'Personal details',exact:true}).click();
        return dialog;
      };
      const speedBoard = scope => scope.getByRole('region',{name:'Speed Board for Chrome',exact:true});
      const enquiries = async () => {
        const nav=page.getByRole('navigation',{name:'Workspace navigation'});
        const trading=nav.getByRole('button',{name:'Trading',exact:true});
        if (await trading.getAttribute('aria-expanded')!=='true') await trading.click();
        await nav.getByRole('button',{name:'Enquiries',exact:true}).click();
        return page.getByRole('dialog',{name:'Enquiries',exact:true});
      };
      try {
        await page.goto(base);
        await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible();
        await expect(speedBoard(page)).toHaveCount(0);
        await expect(page.locator('footer')).toContainText('ECOSYSTEM 1.0 | FRATELLI COSULICH');
        assert.equal(privateReads,0);
        actor={...owner};
        await invalidateFixtureAuthority(page,{user:actor,preview});
        await expect(page.locator('.hud-identity')).toContainText(owner.displayName);
        await expect(page.locator('[data-resource="activity"], [data-resource="hat"], .ui-button--contribution:visible, .contribution-action-hint:visible')).toHaveCount(0);
        await expect(page.getByRole('button',{name:'Developer mode',exact:true})).toHaveCount(0);
        const account = await details();
        await expect(speedBoard(account)).toHaveCount(0);
        await expect(account.getByRole('button',{name:'Personal details',exact:true})).toHaveAttribute('aria-current','page');
        await expect(account.getByRole('button',{name:'User Management',exact:true})).toBeVisible();
        await expect(account.getByRole('button',{name:'Contribution',exact:true})).toHaveCount(0);
        await expect(account.locator('.window-foot')).toContainText('ECOSYSTEM 1.0 | FRATELLI COSULICH');
        assert.equal(await account.locator('.live-dot').evaluate(dot => getComputedStyle(dot).backgroundColor), 'rgb(57, 196, 51)');
        await expect(account.getByText(group,{exact:true})).toBeVisible();
        await expect(account.getByRole('button',{name:'Connect dispatcher',exact:true})).toBeVisible();
        await shot('assigned-group');
        await account.getByRole('button',{name:'User Management',exact:true}).click();
        await account.getByRole('navigation',{name:'Offices'}).getByRole('button',{name:/^CREDIT/}).click();
        const entry=account.locator('.users-access-list button').filter({hasText:member.displayName});
        await entry.click();
        const office=account.getByRole('combobox',{name:'Office',exact:true});
        const manager=account.getByRole('checkbox',{name:'Credit Manager',exact:true});
        const saveChanges=account.getByRole('button',{name:'Save changes',exact:true});
        await expect(saveChanges).toBeDisabled();
        await expect(manager).not.toBeChecked();
        await manager.check();
        await expect(saveChanges).toBeEnabled();
        await manager.uncheck();
        await expect(saveChanges).toBeDisabled();
        await manager.check();
        await office.selectOption('sg');
        await expect(account.getByRole('checkbox',{name:'Manager',exact:true})).toBeChecked();
        await office.selectOption('CREDIT');
        await expect(manager).toBeChecked();
        await manager.scrollIntoViewIfNeeded();
        await shot('credit-manager-edit');
        await account.getByRole('button',{name:'Save changes',exact:true}).click();
        await expect(entry).toContainText('Credit Manager');
        await expect(saveChanges).toBeDisabled();
        await account.locator('.users-access-editor').getByRole('button',{name:'Close',exact:true}).click();
        await entry.scrollIntoViewIfNeeded();
        await shot('credit-manager-badge');
        await account.getByRole('button',{name:'Add user',exact:true}).click();
        await expect(manager).not.toBeChecked();
        await close();
        const navigation=page.getByRole('navigation',{name:'Workspace navigation'});
        await navigation.getByRole('button',{name:'Ports & Suppliers',exact:true}).click();
        await navigation.getByRole('button',{name:'Countries & Ports',exact:true}).click();
        const location=page.getByRole('dialog',{name:'Countries & Ports',exact:true});
        await expect(location.getByRole('heading',{name:'Singapore',exact:true})).toBeVisible();
        await expect(location.getByRole('button',{name:/^(Port Index|Country Index|Add location)$/i})).toHaveCount(0);
        await shot('singapore-only'); await close();
        for (const [role,label,officeId] of roles) {
          const footer=page.locator('.home-display-controls');
          await footer.getByRole('button',{name:'View as',exact:true}).click();
          await footer.getByRole('combobox',{name:'Preview office',exact:true}).selectOption('sg');
          await footer.getByRole('button',{name:label,exact:true}).click();
          const banner=page.getByRole('status',{name:'Role preview'}).first();
          await expect(banner).toContainText(officeId==='CREDIT'?label:'SINGAPORE');
          assert.deepEqual(preview,{role,officeId,officeName:officeId==='CREDIT'?'CREDIT':'SINGAPORE',readOnly:true});
          if (label==='Credit Manager') {
            await expect(page.locator('.hud-identity')).toContainText(label);
            await footer.getByRole('button',{name:'View as',exact:true}).click();
            await expect(footer.getByRole('button',{name:label,exact:true})).toHaveAttribute('aria-pressed','true');
            await expect(footer.getByRole('button',{name:'Manager',exact:true})).toHaveAttribute('aria-pressed','false');
            await shot('credit-manager-preview');
            await footer.getByRole('button',{name:'View as',exact:true}).click();
          }
          const dialog=await enquiries();
          await expect(dialog.getByRole('button',{name:'NEW ENQUIRY',exact:true})).toBeDisabled();
          await expect(dialog.locator('[data-commercial-id]')).toHaveCount(0);
          if (role==='spc-trader') await shot('spc-preview');
          await close();
          const before=privateReads;
          const privateDetails=await details(); await expect(privateDetails.getByText(group,{exact:true})).toHaveCount(0);
          await expect(speedBoard(privateDetails)).toHaveCount(0);
          assert.equal(privateReads,before);
          await close();
          await page.getByRole('button',{name:'Back to '+owner.displayName,exact:true}).first().click();
        }
        const footer=page.locator('.home-display-controls');
        await footer.getByRole('button',{name:'View as',exact:true}).click();
        await footer.getByRole('button',{name:'USER',exact:true}).click();
        await footer.getByRole('combobox',{name:'Preview user'}).selectOption(member.id);
        await footer.getByRole('button',{name:'VIEW AS USER'}).click();
        await expect(page.getByRole('status',{name:'Role preview'}).first()).toContainText(member.displayName+' · Credit Manager');
        await page.getByRole('button',{name:'Back to '+owner.displayName,exact:true}).first().click();
        for (const [index,[role,label,officeId]] of roles.entries()) {
          actor={...owner,id:'10000000-0000-4000-8000-00000000000'+(index+2),
            displayName:'SYNTHETIC '+role.toUpperCase(),isAdmin:false,isSpcTrader:role==='spc-trader',isManager:role==='manager',
            officeId,officeName:officeId==='CREDIT'?'CREDIT':'SINGAPORE'};
          await invalidateFixtureAuthority(page,{user:actor,preview});
          await expect(page.locator('.hud-identity')).toContainText(actor.displayName);
          if (label==='Credit Manager') await expect(page.locator('.hud-identity span')).toHaveText(label);
          await expect(page.getByRole('button',{name:'View as',exact:true})).toHaveCount(0);
          const read=page.waitForResponse(response=>new URL(response.url()).searchParams.get('scope')==='workbench');
          const dialog=await enquiries(); await read;
          await expect(dialog.getByRole('button',{name:'Open '+actor.displayName+' VESSEL',exact:true})).toBeVisible();
          await expect(dialog.getByText('SHARED SYNTHETIC QUEUE',{exact:true})).toHaveCount(0);
          await expect(dialog.getByRole('button',{name:'Singapore queue',exact:true})).toHaveCount(0);
          await close();
          const privateDetails=await details();
          await expect(privateDetails.getByRole('button',{name:'User Management',exact:true})).toHaveCount(0);
          await expect(privateDetails.getByText('Synthetic Member Group',{exact:true})).toBeVisible();
          if (role==='spc-trader') {
            const setup = speedBoard(privateDetails);
            const link = setup.getByRole('link');
            await expect(link).toHaveText('Download ZIP · 1.10.0');
            await expect(link).toHaveAttribute('href','/api/access/spc-speed-board');
            await expect(link).toHaveAttribute('target','_blank');
            const status = setup.getByRole('status', {includeHidden:true});
            await expect(status).toBeEmpty();
            await expect(setup).not.toContainText('Not detected');
            const help = setup.getByText('Already installed?', {exact:true});
            await help.scrollIntoViewIfNeeded();
            await expect(setup.locator('details')).toHaveJSProperty('open',false);
            await shot('spc-speed-board-download');
            await help.click();
            await expect(setup.locator('details')).toHaveJSProperty('open',true);
            await expect(setup).toContainText('Chrome profile');
            await setup.locator('details').scrollIntoViewIfNeeded();
            await shot('spc-speed-board-help');
            await page.evaluate(() => {
              document.addEventListener('eco-speed-board-check', () => {
                document.dispatchEvent(new CustomEvent('eco-speed-board-version', {detail:'invalid'}));
                document.dispatchEvent(new CustomEvent('eco-speed-board-version', {
                  detail: JSON.stringify({ id:'a'.repeat(32), version:'1.9.0' }),
                }));
              });
              window.dispatchEvent(new Event('focus'));
            });
            await expect(setup).toContainText('Installed · 1.9.0');
            await expect(setup).toContainText('Update available');
            await expect(link).toHaveText('Download update · 1.10.0');
            await expect(help).toHaveCount(0);
            await link.scrollIntoViewIfNeeded();
            await shot('spc-speed-board');
            const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
            latest = '1.9.0';
            await focus();
            await expect(status).toHaveText('Up to date · 1.9.0');
            await expect(link).toHaveText('Download again');
            await shot('spc-speed-board-current');
            latest = null;
            await focus();
            await expect(status).toHaveText('Installed · 1.9.0');
            await expect(link).toHaveText('Download ZIP');
            latest = '1.10.0';
            storeId = 'a'.repeat(32);
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await expect(link).toHaveText('View in Chrome Web Store');
            await expect(setup).toContainText('Chrome updates automatically');
            await link.scrollIntoViewIfNeeded();
            await shot('spc-speed-board-store');
            storeId = 'b'.repeat(32);
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await expect(link).toHaveText('Install Speed Board');
            await expect(setup).toContainText('Manual copy');
            await page.evaluate(() => {
              document.addEventListener('eco-speed-board-check', () => {
                document.dispatchEvent(new CustomEvent('eco-speed-board-version', {
                  detail: JSON.stringify({ id:'b'.repeat(32), version:'1.10.0' }),
                }));
              });
            });
            await focus();
            await expect(status).toContainText('Multiple copies detected');
            await expect(link).toHaveCount(0);
            await status.scrollIntoViewIfNeeded();
            await shot('spc-speed-board-copies');
          } else {
            await expect(speedBoard(privateDetails)).toHaveCount(0);
          }
          await expect(privateDetails.getByRole('button',{name:'Connect dispatcher',exact:true})).toHaveCount(0); await close();
        }
        assert.ok(queueReads>=1); assert.deepEqual(problems,[]);
        cases.push({engine,width,theme,passed:true}); console.log(`PASS ${engine} ${width} ${theme} · five presets and private groups`);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
}
await writeFile(`${out}/report.json`,JSON.stringify(cases));
