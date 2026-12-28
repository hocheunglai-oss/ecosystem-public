import { chromium, webkit, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { installEmptyLiveInbox } from './fixtures/empty-live-inbox.mjs';
import { installStagingCookies } from './fixtures/protection-cookies.mjs';

const base=process.env.ECO_RELEASE_UI_ORIGIN || 'http://127.0.0.1:4289';
const out=process.env.ECO_RELEASE_UI_OUTPUT || 'output/account-setup';
await mkdir(out,{recursive:true});
for (const engine of [chromium,webkit]) {
  const browser=await engine.launch();
  try {
    for(const width of [1440,320,390]) for(const theme of ['light','dark']){
      const ctx=await browser.newContext({viewport:{width,height:width===320?640:870},reducedMotion:'reduce'});
      await installStagingCookies(ctx,base);
      await installEmptyLiveInbox(ctx);
      await ctx.addInitScript(t=>localStorage.setItem('ecosystem.theme.v1',t),theme);
      const groups=width===320?[]:width===390?['Sample Hong Kong Group','Sample MSC Group']:['Sample Trading Group'];
      let member={id:'11111111-1111-4111-8111-111111111111',displayName:'Sample Trader',email:'sample.trader@example.test',isAdmin:false,
        officeId:'hk',officeName:'Hong Kong',phone:'+85212345678',isActive:true,activated:true,passwordChangeSuggested:false,revision:1,
        setup:{started:true,passwordChanged:false,pending:false,groups}};
      const requests=[];
      let session=false, enabled=false;
      await ctx.route('**/api/**',route=>{
        const p=new URL(route.request().url()).pathname;
        let json={items:[],count:0,requests:[],offices:[{id:'hk',name:'Hong Kong'}],users:[member]};
        if(p==='/api/access/session'&&!session)return route.fulfill({status:401,json:{user:null}});
        if(p==='/api/access/password'){
          expect(route.request().postDataJSON()).toEqual({newPassword:'Sample1234'});
          member={...member,revision:2,setup:{...member.setup,passwordChanged:true}};
        }
        if(p==='/api/access/phone-requests')json={requests,offices:['Hong Kong','Singapore']};
        if(['/api/access/phone-requests','/api/access/profile-requests'].includes(p)&&route.request().method()==='POST'){
          const {requestId,field,value,phone}=route.request().postDataJSON();
          const request={id:requestId,field,userId:member.id,requestedAt:new Date().toISOString(),
            displayName:member.displayName,email:member.email,officeName:member.officeName,status:'pending',requestedValue:value,requestedPhone:phone};
          requests.push(request);json={request};
        }
        if(p==='/api/access/confirm-setup'){
          expect(route.request().postDataJSON()).toEqual({revision:2,groups,pending:requests.map(r=>r.id).sort()});
          delete member.setup;member.isAdmin=true;json={confirmed:true};
        }
        if(p==='/api/access/setup-roster'&&route.request().method()==='POST'){
          expect(route.request().postDataJSON()).toEqual({start:['22222222-2222-4222-8222-222222222222']});
          enabled=true;
        }
        if(p==='/api/access/setup-roster')json={items:[{id:member.id,name:member.displayName,email:member.email,state:{started:true,complete:true,passwordChanged:true,pending:false}},
          {id:'22222222-2222-4222-8222-222222222222',name:'Sample User',email:'example@example.test',state:{started:enabled}}]};
        if(p==='/api/access/login')session=true;
        if(['/api/access/session','/api/access/password','/api/access/login'].includes(p))json={user:member};
        return route.fulfill({json});
      });
      const page=await ctx.newPage();page.setDefaultTimeout(6000);
      const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
      const btn=name=>page.getByRole('button',{name,exact:true});
      const shot=async name=>{
        await page.screenshot({path:out+'/'+[engine.name(),theme,width,name].join('-')+'.png'});
        expect(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open],.setup-content')].every(e=>e.scrollWidth<=e.clientWidth+1))).toBe(true);
      };
      await page.goto(base);
      await page.locator('input[type=email]').fill(member.email);
      await page.locator('input[type=password]').fill('Sample1234');
      await shot('login');
      // Simulate an open sign-in tab whose previous deployment's chunks have been retired.
      const lateScripts=[];
      const noScripts=async route=>{lateScripts.push(route.request().url());await route.abort();};
      await page.route('**/assets/*.js',noScripts);
      let navigations=0;
      page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++;});
      await page.locator('.entry-submit').click();
      await page.locator('.setup-content .password-settings').waitFor();await shot('password');
      await expect(page.getByLabel('Current password')).toHaveCount(0);
      await expect(btn('Close dialog')).toHaveCount(0);
      await page.keyboard.press('Escape');await page.mouse.click(1,1);
      await expect(page.locator('.setup-content')).toBeVisible();
      await expect(btn('Settings')).toHaveCount(0);
      const password=page.getByLabel('New password',{exact:true});
      await password.fill('Sample1234');
      await expect(btn('Show password').locator('svg')).toBeVisible();
      await expect(btn('Show password')).toHaveText('');
      await btn('Show password').click();
      await expect(page.getByLabel('Confirm password',{exact:true})).toHaveAttribute('type','password');
      await shot('revealed');
      await expect(password).toHaveAttribute('type','text');
      await expect(password).toHaveCSS('text-transform','none');
      await password.fill('Sample1234');
      await expect(password).toHaveValue('Sample1234');
      await btn('Hide password').click();
      await expect(password).toHaveAttribute('type','password');
      await page.getByLabel('Confirm password',{exact:true}).fill('Sample1234');
      await btn('Show confirmation password').click();
      await expect(page.getByLabel('Confirm password',{exact:true})).toHaveValue('Sample1234');
      await expect(password).toHaveAttribute('type','password');
      await btn('Hide confirmation password').click();
      await btn('Save password').click();
      await btn('Confirm details').waitFor();
      await expect(page.locator('.setup-content dt').filter({hasText:/spc whatsapp group/i})).toHaveCount(groups.length?1:0);
      await shot('profile');
      await btn('Request change').click();await page.locator('.personal-phone-form').waitFor();await shot('request');
      if(width!==320){
        await page.getByLabel('Name',{exact:true}).fill('New name');
        await page.getByLabel('WhatsApp phone',{exact:true}).fill('+852 8765 4321');
        await expect(page.getByLabel('WhatsApp phone',{exact:true})).toHaveValue('+85287654321');
        await btn('Submit request').click();await btn('Confirm other details').waitFor();
        expect(requests.map(r=>r.requestedValue||r.requestedPhone)).toEqual(['NEW NAME','+85287654321']);
        await shot('pending');
        const [exit,change,confirm]=await Promise.all(['Sign out','Request change','Confirm other details'].map(name=>btn(name).boundingBox()));
        if(width>600){
          expect(exit.x+exit.width).toBeLessThan(change.x);
          expect(change.x+change.width).toBeLessThan(confirm.x);
          expect(exit.y).toBe(confirm.y);
        }else expect(exit.y).toBeGreaterThanOrEqual(confirm.y+confirm.height);
        await btn('Confirm other details').click();
      } else {
        await btn('Cancel').click();await btn('Confirm details').click();
      }
      await btn('Continue').waitFor();
      expect(navigations).toBe(0);
      expect(lateScripts).toEqual([]);
      await page.unroute('**/assets/*.js',noScripts);
      await btn('Continue').click();
      await page.reload();await btn('Settings').click();await btn('User Management').click();
      await btn('Account setup').click();await page.locator('.setup-list > div').first().waitFor();await shot('admin');
      await btn('Review rollout (1)').click();await expect(page.locator('.setup-list > div')).toHaveCount(1);
      await shot('review');
      await btn('Enable setup').click();
      await expect(btn('Review rollout (0)')).toBeDisabled();
      await expect(page.locator('.setup-list > div')).toHaveCount(2);
      expect(errors).toEqual([]);await ctx.close();
      console.log(engine.name(),theme,width,'passed');
    }
  }finally{await browser.close();}
}
