import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit, expect } from '@playwright/test';
import { installSharedLocations } from './fixtures/shared-locations.mjs';
import { invalidateFixtureAuthority } from './fixtures/authority-transition.mjs';

const base = process.env.ECO_ADMIN_UI_ORIGIN || 'http://127.0.0.1:4286';
const out = 'output/remote-ui';
await mkdir(out,{recursive:true});
const member = {id:'10000000-0000-4000-8000-000000000001', displayName:'Sample trader', email:'sample@example.test',
  officeId:'hk',officeName:'Hong Kong',isAdmin:false,isSpcTrader:false,isManager:false,isActive:true,activated:true,
  passwordChangeSuggested:false,revision:1};
const admin = {...member,id:'10000000-0000-4000-8000-000000000002', displayName:'Sample admin',email:'admin@example.test',isAdmin:true};
const button = (page,name) => page.getByRole('button',{name,exact:true});
for (const [engine,type] of Object.entries({chromium,webkit})) {
 if (process.env.ECO_TEST_ENGINE && process.env.ECO_TEST_ENGINE!==engine) continue;
 const browser = await type.launch({headless:true});
 try {
  for (const width of [1440,320,390]) for (const theme of ['light','dark']) {
   if (process.env.ECO_TEST_WIDTH && Number(process.env.ECO_TEST_WIDTH)!==width || process.env.ECO_TEST_THEME && process.env.ECO_TEST_THEME!==theme) continue;
   const label=engine+'-'+width+'-'+theme;
   const issues=[];
   let room, signedOut=true;
   const snapshot = async (page,stage) => {
    await page.screenshot({path:out+'/'+label+'-'+stage+'.png'});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label+' '+stage);
   };
   const session = user => user===member && room && !room.guest ? {...user,remoteInvitation:{id:room.id,name:admin.displayName}} : user;
   async function open(user){
    const context=await browser.newContext({viewport:{width,height:width===320?680:850},reducedMotion:'reduce',isMobile:width<760,hasTouch:width<760});
    await context.addInitScript(value=>localStorage.setItem('ecosystem.theme.v1',value),theme);
    const page=await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror',error=>issues.push(error.message));
    await page.route('**/api/**',async route=>{
     const req=route.request(),path=new URL(req.url()).pathname;
     const respond=json=>route.fulfill({json});
     if (path==='/api/access/session') return signedOut?route.fulfill({status:401,json:{}}):respond({user:session(user)});
     if (path==='/api/enquiries/inbox') return respond({items:[],nextCursor:null,unreadCount:0,remoteInvitationId:session(user).remoteInvitation?.id});
     if (path==='/api/access/users') return respond({users:[member,admin,{...member,isActive:false,displayName:'Disabled'}],offices:[]});
     if (path.startsWith('/api/location-knowledge/')) return route.fallback();
     if (path==='/api/profile-tabs/list') {
      const query=new URL(req.url()).searchParams;
      return respond({target:{kind:query.get('kind'),id:query.get('id')},shared:{revision:0,tabs:[]},private:{revision:0,tabs:[]}});
     }
     if (path==='/api/admin/remote'){
      const m=req.postDataJSON();
      assert.ok(!JSON.stringify(m).includes('TEST INPUT'));
      if (m.op==='request'){
       assert.equal(user,admin);assert.equal(m.target,member.id);
       room={id:crypto.randomUUID(),owner:m.key,frameNo:0,cmdNo:0};
       return respond({state:'waiting',id:room.id});
      }
      if (!room || room.id!==m.id) return respond({state:'ended'});
      if (m.op==='end'){room=undefined;return respond({state:'ended'});}
      if (m.op==='approve'){assert.equal(user,member);room.guest=m.key;return respond({state:'connected',key:room.owner});}
      if (!room.guest){assert.equal(m.payload,undefined);return respond({state:'waiting'});}
      if (user===admin){
       if (m.payload) {room.cmd=m.payload;room.cmdNo++;}
       return respond({state:'connected',key:room.guest,sequence:room.frameNo,payload:m.seen<room.frameNo?room.frame:null,busy:!!room.cmd});
      }
      if (m.payload) {room.frame=m.payload;room.frameNo++;}
      if (m.seen===room.cmdNo) room.cmd=null;
      return respond({state:'connected',sequence:room.cmdNo,payload:room.cmd});
     }
     return respond({requests:[],items:[],routes:[],nextCursor:null,unreadCount:0,count:0});
    });
    await installSharedLocations(context,{user:()=>user});
    await page.goto(base);
    return page;
   }
   const a=await open(admin);
   await expect(a.locator('.access-login')).toBeVisible();
   await expect(button(a,'Remote')).toHaveCount(0);
   await snapshot(a,'entry');
   signedOut=false;
   await invalidateFixtureAuthority(a,{user:admin});
   const u=await open(member);
   const remote=button(a,'Remote'), brief=button(a,'DEVELOPMENT BRIEF');
   await expect(a.locator('.is-signed-in')).toBeVisible();
   if (width<760) {
    await expect(remote).toHaveCount(0);
    await expect(brief).toHaveCount(0);
    await expect(a.locator('.home-display-controls .ecosystem-feedback')).toHaveCount(0);
    await snapshot(a,'mobile-home');
    // A desktop admin can still help a mobile recipient.
    await a.setViewportSize({width:1440,height:850});
   }
   await expect(remote).toBeVisible();
   assert.ok((await remote.boundingBox()).height>=44);
   await expect(u.locator('.is-signed-in')).toBeVisible();
   await expect(button(u,'Remote')).toHaveCount(0);
   await expect(button(u,'DEVELOPMENT BRIEF')).toHaveCount(0);
   const appearance=element=>{
    const style=getComputedStyle(element);
    return ['color','backgroundColor','backgroundImage','borderTop','borderRadius','boxShadow','textShadow',
      'fontSize','fontWeight','letterSpacing','lineHeight','textAlign','textTransform'].map(key=>style[key]);
   };
   const expected=await brief.evaluate(appearance);
   assert.deepEqual(await remote.evaluate(appearance),expected);
   await a.locator('.home-display-controls').scrollIntoViewIfNeeded();
   await snapshot(a,'home');
   await remote.focus();
   await expect(remote).toHaveCSS('outline-color','rgb(255, 255, 255)');
   await expect(remote).toHaveCSS('outline-style','solid');
   await expect(remote).toHaveCSS('outline-width','3px');
   await expect(remote).toHaveCSS('outline-offset','-3px');
   if (width===1440) {
    await remote.hover();
    assert.deepEqual(await remote.evaluate(appearance),expected);
   }
   // Let the recipient discover the request without forcing a session refresh or a tab switch.
   const request = async () => {
    await button(a,'Remote').click();
    await expect(a.locator('.remote-users button')).toHaveCount(1);
    await snapshot(a,'list');
    const start=Date.now();
    await a.locator('.remote-users button').click();
    await expect(a.getByText(/Waiting for approval/i)).toBeVisible();
    await expect(button(u,'Approve')).toBeVisible({timeout:10_000});
    console.log(label,'prompt in',Date.now()-start,'ms');
    await expect(u.locator('.remote-prompt p')).toHaveText(admin.displayName+' requests remote control.');
    await expect(button(u,'Decline')).toBeVisible();
    await expect(a.locator('iframe')).toHaveCount(0);
   };
   if (width===1440 && theme==='light') {
    await request();
    await button(u,'Decline').click();
    await expect(a.getByText('Request closed')).toBeVisible();
    await expect(a.locator('iframe')).toHaveCount(0);
    await button(a,'Close dialog').click();
   }
   if (width===390 && theme==='dark') {
    await request();
    await button(a,'Cancel').click();
    await expect(button(u,'Approve')).toHaveCount(0,{timeout:10_000});
   }
   await request();
   await snapshot(u,'approve');
   await button(u,'Approve').click();
   await expect(button(u,'Disconnect')).toBeVisible();
   const view=a.frameLocator('iframe[title="Remote ECO"]');
   try {
    await expect(button(view,'Ports & Suppliers')).toBeVisible({timeout:8000});
    await expect(view.locator('.home-display-controls .ecosystem-feedback')).toHaveCount(width<760?0:1);
    await expect(view.locator('[data-remote],.hud-personal-menu')).toHaveCount(0);
    await snapshot(a,'connected');
    if (width===1440 && theme==='light' || width===320 && theme==='dark') {
      // The recipient can navigate while the administrator is connected.
      await button(u,'Ports & Suppliers').click();
      await expect(button(view,'Ports & Suppliers')).toHaveAttribute('aria-expanded','true');
      await button(view,'Countries & Ports').click();
      const local=u.locator('.workspace-window[open]'), mirror=view.locator('.workspace-window[open]');
      await expect(local).toHaveAttribute('data-workspace','ports');
      await expect(mirror).toHaveAttribute('data-workspace','ports');
      await expect(mirror.locator('.location-workspace-profile')).toBeVisible();
      const layout=dialog=>[dialog.clientHeight,getComputedStyle(dialog.querySelector('.window-content')).overflowY];
      await expect.poll(async()=>mirror.evaluate(layout)).toEqual(await local.evaluate(layout));
      const menu=mirror.locator('.knowledge-settings-panel');
      await expect(menu).toHaveCount(0);
      if (width===1440) {
        await button(view,'Location settings').click();
        await expect(menu).toBeVisible();
        await expect(menu).toBeInViewport({ratio:0.99});
        await button(view,'Location settings').click();
        await expect(menu).toHaveCount(0);
      } else {
        await expect(button(u,'Location settings')).toHaveCount(0);
        await expect(button(view,'Location settings')).toHaveCount(0);
        await expect(mirror.locator('.knowledge-profile-search')).toBeVisible();
        // A new screen replaces the dialog. Resolve the target when dispatching the wheel event.
        await mirror.dispatchEvent('wheel',{deltaY:200,bubbles:true,cancelable:true});
        await expect.poll(()=>local.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
        await expect.poll(()=>mirror.evaluate(e=>e.scrollTop)).toBe(await local.evaluate(e=>e.scrollTop));
      }
      await snapshot(a,'ports');
      await button(view,'Close workspace').click();
      await expect(local).toHaveCount(0);
      await expect(mirror).toHaveCount(0);
    }
    if (width<760) {
      const ports=button(view,'Ports & Suppliers');
      if(await ports.getAttribute('aria-expanded')!=='true') await ports.click();
      await button(view,'Countries & Ports').click();
    } else await view.locator('.home-display-controls .ecosystem-feedback').click();
    const field=scope=>scope.locator(width<760?'.knowledge-profile-search input':'.eco-feedback-portal input').first();
    await expect(field(view)).toBeVisible();
    await field(view).fill('TEST INPUT');
    await expect(field(u)).toHaveValue('TEST INPUT',{timeout:8000});
    await snapshot(a,'edit');
    await snapshot(u,'indicator');
    const status=await u.locator('.remote-indicator').boundingBox(), editor=await u.locator('dialog[open]').boundingBox();
    assert.ok(status && editor && status.y+status.height <= editor.y+1);
    await field(u).fill('LOCAL INPUT');
    await expect(field(view)).toHaveValue('LOCAL INPUT',{timeout:8000});
    await button(width===320 ? a:u,'Disconnect').click();
    await expect(a.locator('iframe')).toHaveCount(0);
    await expect(button(u,'Disconnect')).toHaveCount(0);
    assert.deepEqual(issues,[]);
    console.log(label,'OK');
   }catch(error){
    await snapshot(a,'failed');await snapshot(u,'user-failed');
    console.log(issues,room?.frameNo,room?.cmdNo); throw error;
   }finally{await a.context().close();await u.context().close();}
  }
 }finally{await browser.close();}
}
