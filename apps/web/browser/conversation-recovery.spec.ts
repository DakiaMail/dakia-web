import { test, expect } from "@playwright/test";
import { accounts, content, page as mail } from "./fixtures";
test.use({timezoneId:"UTC"});
const fixtureAccounts = [{...accounts[0],id:"sample",email:"reader@example.test",display_name:"Sample",provider:"imap" as const}];
const message = {...mail.rows[0], account_id:"sample",subject:"Fixture message",received_at:"2001-02-03T09:15:00Z",sender:{name:"Example sender",email:"sender@example.test"},to:[{name:"Reader",email:"reader@example.test"}]};
for (const dark of [false,true]) test(`mobile attention default and explicit choice ${dark}`,async({page})=>{
 await page.clock.setFixedTime(new Date("2001-02-04T12:00:00Z"));
 await page.setViewportSize({width:390,height:620});
 if(dark)await page.addInitScript(()=>localStorage.setItem('dakia-theme','dark'));
 const notice={...message,classification:{status:"ready",kind:"automated",kind_override:null,types:["security_alert"],attention:[{label:"Account security",expires_at:null}],attention_override:null,details:[],policy_revision:"personal-first-8",type_overrides:{}}};
 await page.route('**/api/**',route=>{
  const path=new URL(route.request().url()).pathname;
  const value=path==='/api/session'?{user_id:'conversation-fixture',csrf_token:'fixture'}:path==='/api/accounts'?fixtureAccounts:path.endsWith('/mailbox-counts')?{starred:0,attention:1}:path==='/api/search'?{...mail,rows:[notice]}:path.endsWith('/events')?null:[];
  return route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
 });
 await page.goto('/');
 const strip=page.getByRole('region',{name:'Needs attention',exact:true}), toggle=strip.locator('.attention-toggle');
 await expect(toggle).toHaveAttribute('aria-expanded','false');
 await expect(strip.locator('.attention-count')).toHaveText('1');
 await expect(strip.locator('.attention-open')).toBeHidden();
 await page.setViewportSize({width:1480,height:980});await expect(toggle).toHaveAttribute('aria-expanded','true');
 await page.setViewportSize({width:390,height:620});await expect(toggle).toHaveAttribute('aria-expanded','false');
 await toggle.focus();await page.keyboard.press('Enter');await expect(toggle).toBeFocused();await expect(strip.locator('.attention-open')).toBeVisible();
 await page.reload();await expect(toggle).toHaveAttribute('aria-expanded','true');
 await page.setViewportSize({width:1480,height:980});await expect(toggle).toHaveAttribute('aria-expanded','true');
 await toggle.press('Space');await expect(toggle).toHaveAttribute('aria-expanded','false');
 await page.setViewportSize({width:390,height:620});await expect(toggle).toHaveAttribute('aria-expanded','false');
 await page.getByRole('button',{name:'Close navigation',exact:true}).press('Enter');
 await expect(page.getByRole('button',{name:'Open navigation',exact:true})).toBeVisible();
 await page.screenshot({path:`artifacts/conversation-recovery/attention-${dark?'dark':'light'}.png`,animations:'disabled'});
});
for(const failure of ['initial','continuation','expired','known-thread','transient','pending','none'] as const)test(`mobile conversation discovery ${failure}`,async({page})=>{
 await page.clock.setFixedTime(new Date("2001-02-04T12:00:00Z"));
 await page.setViewportSize({width:390,height:700});
 let failures=0,complete=false;
 let release=()=>{};const pending=new Promise<void>(resolve=>{release=resolve;});
 const rows = failure === 'known-thread' ? [message, {...message, id: 'reply', received_at: '2001-02-02T09:15:00Z'}] : [message];
 await page.route('**/api/**',async route=>{
  const url=new URL(route.request().url()),path=url.pathname;
  const respond=(value:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(value)});
  if(path==='/api/session')return respond({user_id:'conversation-fixture',csrf_token:'fixture'});
  if(path==='/api/accounts')return respond(fixtureAccounts);
  if(path==='/api/search'||path.endsWith('/messages'))return respond({...mail,rows:[message]});
  if(path.endsWith('/conversation')){
   if(url.searchParams.has('snapshot'))return respond({rows,complete,continuation:null});
   const continuation=url.searchParams.has('continuation');
   if(failures < (failure==='expired'||failure==='transient'?1:2) && (((failure==='initial'||failure==='transient'||failure==='known-thread')&&!continuation)||((failure==='continuation'||failure==='expired')&&continuation))){failures++;return respond({code:failure==='expired'?'conversation_refresh_required':'provider_unavailable'},failure==='expired'?409:502);}
   if(continuation && failure==='pending')await pending;
   if(continuation || failure==='none'){complete=true;return respond({rows,complete:true,continuation:null});}
   return respond({rows,complete:false,continuation:'opaque-fixture'});
  }
  if(path.endsWith('/unsubscribe'))return respond(null);
  if(path.includes('/messages/'))return respond({...content,message:message,html:'<p>Example message body</p>',text:'Example message body',attachments:[{id:'file-a',filename:'alpha.txt',size_bytes:128,mime_type:'text/plain'},{id:'file-b',filename:'beta.txt',size_bytes:256,mime_type:'text/plain'},{id:'file-c',filename:'gamma.txt',size_bytes:384,mime_type:'text/plain'}]});
  return respond([]);
 });
 await page.goto('/');await page.getByRole('button',{name:/Example sender.*Fixture message/}).press('Enter');
 await expect(page.locator('.conversation-message')).toHaveCount(rows.length);
 const selected=page.locator('.conversation-message').first();
 await expect(selected.frameLocator('iframe[title="Message body"]').getByText('Example message body')).toBeVisible();
 await expect(selected.locator('.attachment')).toHaveCount(3);
 await expect(selected.locator('.conversation-summary time')).toHaveAttribute('datetime','2001-02-03T09:15:00Z');
 await expect(selected.locator('.attachment').first()).toHaveAttribute('href',/file-a/);
 const error=page.getByRole('article',{name:'Conversation'}).getByRole('alert');
 if(failure==='pending'){await expect(error).toHaveCount(0);await page.screenshot({path:'artifacts/conversation-recovery/message-pending.png'});release();}
 if(failure==='known-thread'){
  await expect(error).toContainText('Couldn’t check for more messages.');
  await page.getByRole('button',{name:'Retry conversation',exact:true}).press('Enter');
  await expect.poll(()=>complete).toBe(true);
 } else if (failure==='initial'||failure==='continuation'||failure==='expired') {
  await expect.poll(()=>failures).toBe(failure==='expired'?1:2);
 } else {
  await expect.poll(()=>complete).toBe(true);
 }
 await expect(error).toHaveCount(0);
 await expect(page.locator('.conversation-message')).toHaveCount(rows.length);await expect(selected.locator('.attachment')).toHaveCount(3);
 await expect(page.getByRole('button',{name:'Original size',exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.screenshot({path:`artifacts/conversation-recovery/message-recovered-${failure}.png`});
});
