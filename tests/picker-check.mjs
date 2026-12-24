#!/usr/bin/env node
/*
  Picker check: putting names on shifts, in a real browser, against a stand-in database that lives in the page (2026-12-18).
  It taps and types as a coordinator would and reads back what was saved: one name on every open day of a row, a day left out,
  Undo, the "also at" warning, a one-day pick, and every way another screen can change the show while the name box is open.
  config.js is replaced by one that carries the stand-in, and every request off this machine is blocked except the Google
  Fonts files, so the real board is never read or written.

      PLAYWRIGHT=<package folder> node tests/picker-check.mjs            a laptop and an iPhone size, side by side
      PLAYWRIGHT=<package folder> node tests/picker-check.mjs --shots    also saves pictures to out/picker-check/

  Exit 0: every check passed · 1: a check failed · 2: it couldn't run. Playwright is found as tests/phone-check.mjs finds it.
  Not part of tests/run-all.mjs (that suite needs no browser). Run it after any change to the name box or how a shift is saved.
*/
import http from 'http'; import fs from 'fs'; import os from 'os'; import path from 'path'; import { createRequire } from 'module'; import { fileURLToPath } from 'url';
const REPO=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'), OUT=path.join(REPO,'out','picker-check')+path.sep, SHOTS=process.argv.includes('--shots');
const cantRun=m=>{ console.log("CAN'T RUN: "+m); process.exit(2); };
const req=createRequire(import.meta.url); let pw=null;
for(const t of [process.env.PLAYWRIGHT,'playwright',path.join(os.homedir(),'.local/share/playwright/node_modules/playwright')].filter(Boolean)){ try{ pw=req(t); break; }catch{} }
if(!pw) cantRun('Playwright not found. Set PLAYWRIGHT to the package folder.');
if(SHOTS) fs.mkdirSync(OUT,{recursive:true});
const slot=(r='')=>({rep:r,ft:[]}), D3=['Friday','Saturday','Sunday'], W=['2027-04-23','2027-04-24','2027-04-25'];
const sh=(l,...r)=>({label:l,slots:r.map(slot)});
const ev=(id,name,days,dates,booths,x={})=>({id,data:{year:2027,source:'sheet-sync',name,weekend:'2027-04-23',days,dates,startDate:dates[0],endDate:dates.at(-1),status:'Prospective',tier:'Traditional',cityState:'Mesa, AZ',cost:'$400',costNum:400,booths,...x}});
const rows=()=>({ events:[
  ev('2027-mesa','Mesa Market Place Swapmeet',D3,W,[{label:'A Row',days:D3,dates:W,shifts:[sh('Shift 1','','',''),sh('Shift 2','','','')]},{label:'B Row',days:D3,dates:W,shifts:[sh('Shift 1','','',''),sh('Shift 2','Zach','Zach','Zach')]}]),
  ev('2027-casa','Casa Grande Home & Backyard',['Saturday','Sunday'],W.slice(1),[{label:'',days:['Saturday','Sunday'],dates:W.slice(1),shifts:[sh('Shift 1','Sarah','')]}]),
  ev('2027-one','One Day Fair',['Saturday'],[W[1]],[{label:'',days:['Saturday'],dates:[W[1]],shifts:[sh('Shift 1','')]}]),
  ev('2027-fair','Big County Fair',['Thu (set-up)','Friday','Saturday','Sunday','Mon SE'],['2027-04-22',...W,'2027-04-26'],[{label:'Booth #12',days:['Thu (set-up)','Friday','Saturday','Sunday','Mon SE'],dates:['2027-04-22',...W,'2027-04-26'],shifts:[sh('Shift 1','','','','','')]}])],
  kiosks:[{id:'2027-mall',data:{year:2027,name:'Chandler Fashion Center',status:'Booked',shifts:{'2027-04-25':{rep:'Alec'}},startDate:'2027-04-20',endDate:'2027-04-28'}}], event_contacts:[],history:[],never_work:[],coverage:[],editors:[],
  settings:[{id:'division',data:{name:'Rising Sun',short:'RSD',roster:['Adam J','Alec','Craig','Kendall','Matt A.','Sarah','Zach'],meetings:['2027-01-13']}}] });
const CONFIG=`window.BOARD_CONFIG={supabaseUrl:'http://fake',supabaseAnonKey:'x'};(()=>{const T=window.__T=${JSON.stringify(rows())},subs=[];window.__log=[];const C=x=>JSON.parse(JSON.stringify(x)),J=JSON.stringify;
window.__fire=t=>subs.filter(s=>s.t===t).forEach(s=>s.cb({new:{}}));
const user={email:'a@test'},q=t=>{let f=null,one=false;const o={select:()=>o,order:()=>o,limit:()=>o,in:()=>o,gt:()=>o,eq:(k,v)=>{f=[k,v];return o},maybeSingle:()=>{one=true;return o},single:()=>{one=true;return o},
 then:(a,b)=>{let r=C(T[t]||[]);if(t==='editors')r=[{role:'owner',name:'Tester'}];else if(f)r=r.filter(x=>x[f[0]]===f[1]);return Promise.resolve({data:one?(r[0]||null):r,error:null,count:r.length}).then(a,b)}};return o};
window.supabase={createClient:()=>({from:q,removeChannel(){},channel:()=>{const c={on:(_,o,cb)=>{subs.push({t:o.table,cb});return c},subscribe:()=>c};return c},
 auth:{onAuthStateChange:cb=>{setTimeout(()=>cb('INITIAL_SESSION',{user}),0);return{data:{subscription:{unsubscribe(){}}}}},getSession:async()=>({data:{session:{user}}})},
 rpc:async(n,a)=>{ if(window.__before){const f=window.__before;window.__before=null;f();} window.__log.push(n); await new Promise(r=>setTimeout(r,30));
  const d=(T.events.find(x=>x.id===(a.p_event))||{}).data; if(n==='set_slot'){const s=d.booths[a.p_booth].shifts[a.p_shift].slots,c=s[a.p_day];if(c.rep!==a.p_seen.rep)return{data:{ok:false,why:'changed',now:C(c)},error:null};s[a.p_day]={...c,...C(a.p_value)};setTimeout(()=>__fire('events'),60);return{data:{ok:true,slot:C(s[a.p_day])},error:null}}
  if(n==='set_booths'){if(J(d.booths)!==J(a.p_seen))return{data:{ok:false,why:'changed'},error:null};Object.assign(d,C(a.p_extra),{booths:C(a.p_booths)});setTimeout(()=>__fire('events'),60);return{data:{ok:true},error:null}} return{data:null,error:null}}})}})();`;
const srv=http.createServer((r,s)=>{const p=new URL(r.url,'http://x').pathname;if(p==='/config.js'){s.writeHead(200,{'Content-Type':'text/javascript'});return s.end(CONFIG);}const f=path.join(REPO,p==='/'?'index.html':p);if(p.startsWith('/seed/private')||!fs.existsSync(f)){s.writeHead(404);return s.end();}s.writeHead(200,{'Content-Type':p==='/'?'text/html':f.endsWith('.js')?'text/javascript':'application/octet-stream'});s.end(fs.readFileSync(f));});
await new Promise(r=>srv.listen(0,'127.0.0.1',r)); const BASE=`http://127.0.0.1:${srv.address().port}/`;
let b; try{ b=await pw.chromium.launch(); }catch(e){ srv.close(); cantRun('no browser: '+e.message.split('\n')[0]); }
 let bad=0,good=0; const ok=(c,m,x)=>{console.log((c?'ok    ':'FAIL  ')+m+(c?'':'  '+JSON.stringify(x)));if(c)good++;else bad++;};
async function run(W_,H_,phone){
  const ctx=await b.newContext({viewport:{width:W_,height:H_},serviceWorkers:'block',isMobile:phone,hasTouch:phone,deviceScaleFactor:2}), p=await ctx.newPage(), errs=[]; p.on('pageerror',e=>errs.push(e.message));
  const shot=async f=>{ if(SHOTS) await p.screenshot({path:f}); };
  await p.route('**/*',r=>{const u=r.request().url();return u.startsWith(BASE)||/fonts\.g/.test(u)?r.continue():r.abort();});
  await p.goto(BASE); await p.waitForSelector('[data-year="2027"]'); await p.waitForTimeout(300); await p.click('[data-year="2027"]'); await p.waitForTimeout(200);
  if(!await p.evaluate(()=>document.getElementById('planMode').checked)) await p.evaluate(()=>document.getElementById('planMode').click()); await p.waitForTimeout(300);
  const at=(id,bi,si,di)=>`[data-id="${id}"] .slotpick[data-b="${bi}"][data-s="${si}"][data-d="${di}"]`;
  const names=(id,bi,si)=>p.evaluate(([id,bi,si])=>__T.events.find(x=>x.id===id).data.booths[bi].shifts[si].slots.map(s=>s.rep),[id,bi,si]);
  const toast=()=>p.evaluate(()=>[...document.querySelectorAll('.toast:not(.out)')].map(t=>t.textContent+(t.classList.contains('err')?' [red]':'')).join(' || '));
  const chips=()=>p.evaluate(()=>[...document.querySelectorAll('#pickdays .pdchips button')].map(c=>c.textContent+(c.getAttribute('aria-pressed')==='true'?'*':'')).join(' '));
  const pick=async n=>{await p.locator('#picklist .pickrow',{hasText:n}).first().click();await p.waitForTimeout(350);}, eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b), T=(m)=>`${W_}: ${m}`;
  // fill by typing and Enter
  await p.click(at('2027-mesa',0,0,0)); await p.waitForTimeout(250); await shot(`${OUT}box-${W_}.png`);
  ok(await chips()==='Fri4/23* Sat4/24* Sun4/25*',T('Mesa A Row Shift 1: three days lit'),await chips());
  await p.keyboard.type('crai'); await p.keyboard.press('Enter'); await p.waitForTimeout(400); await shot(`${OUT}done-${W_}.png`);
  ok(eq(await names('2027-mesa',0,0),['Craig','Craig','Craig'])&&eq(await names('2027-mesa',0,1),['','','']),T('typed "crai" + Enter: Craig on all three, the next row untouched'),await names('2027-mesa',0,0));
  ok(/^Craig is on Fri, Sat, Sun at Mesa Market Place Swapmeet, A Row, Shift 1\.Undo$/.test(await toast()),T('says so, with Undo'),await toast());
  ok(eq(await p.evaluate(()=>__log.splice(0)),['set_booths']),T('one save'));
  ok(await p.evaluate(()=>[...document.querySelectorAll('[data-id="2027-mesa"] .slotbox.filled')].filter(x=>/Craig/.test(x.textContent)).length)>=3,T('the board shows him on three days'));
  await p.click('.toast.undo button'); await p.waitForTimeout(400);
  ok(eq(await names('2027-mesa',0,0),['','',''])&&/^Undone/.test(await toast()),T('Undo opens all three again'),await toast());
  // leave a day out; focus stays in the name box
  await p.click(at('2027-mesa',0,0,1)); await p.click('#pickdays [data-fd="2"]'); ok(await p.evaluate(()=>document.activeElement.id)==='pickq',T('the name box keeps the focus after a day button')); await pick('Alec');
  ok(eq(await names('2027-mesa',0,0),['Alec','Alec','']),T('Sunday left out'),await names('2027-mesa',0,0));
  // someone takes Saturday between the read and the write
  await p.click(at('2027-mesa',0,1,0)); await p.evaluate(()=>{__before=()=>{__T.events[0].data.booths[0].shifts[1].slots[1]={rep:'Matt A.',ft:[]};};}); await pick('Kendall');
  ok(eq(await names('2027-mesa',0,1),['Kendall','Matt A.','Kendall'])&&/Skipped Sat \(Matt A\. has it\)/.test(await toast()),T('Matt took Saturday a moment before: kept and named'),[await names('2027-mesa',0,1),await toast()]);
  await p.evaluate(()=>{__T.events[0].data.booths[0].shifts[1].slots[0]={rep:'Sarah',ft:[]};__fire('events');}); await p.waitForTimeout(150); await p.click('.toast.undo button'); await p.waitForTimeout(400);
  ok(eq(await names('2027-mesa',0,1),['Sarah','Matt A.',''])&&/except 1 day someone changed since/.test(await toast()),T('Undo keeps the day Sarah was moved into'),[await names('2027-mesa',0,1),await toast()]);
  // realtime while the box is open: the taken day drops out; then every day gone
  await p.click(at('2027-mesa',1,0,0)); await p.evaluate(()=>{__T.events[0].data.booths[1].shifts[0].slots[1]={rep:'Zach',ft:[]};__fire('events');}); await p.waitForTimeout(250);
  ok(await chips()==='Fri4/23* Sun4/25*',T('a day taken while the box is open drops out of the buttons'),await chips());
  await p.evaluate(()=>{const s=__T.events[0].data.booths[1].shifts[0].slots;s[0]={rep:'Zach',ft:[]};s[2]={rep:'Zach',ft:[]};__fire('events');}); await p.waitForTimeout(250); await p.evaluate(()=>__log.splice(0)); await pick('Craig');
  ok(eq(await names('2027-mesa',1,0),['Zach','Zach','Zach'])&&/Nothing was saved: Fri \(Zach has it\).*\[red\]/.test(await toast())&&!(await p.evaluate(()=>__log.length)),T('every day taken meanwhile: nothing written, red message'),[await names('2027-mesa',1,0),await toast()]);
  // clashes: another show, a mall, a one-day pick
  await p.evaluate(()=>document.querySelectorAll('.toast').forEach(t=>t.remove()));
  await p.click(at('2027-fair',0,0,2)); await p.waitForTimeout(200); ok(await chips()==='Fri4/23* Sat4/24* Sun4/25*',T('set-up and sharpening days are not offered'),await chips()); await pick('Sarah');
  ok(eq(await names('2027-fair',0,0),['','Sarah','Sarah','Sarah',''])&&/Heads up: also at Mesa Market Place Swapmeet, A Row, Shift 2 on Fri 4\/23, and Casa Grande Home & Backyard on Sat 4\/24/.test(await toast()),T('Sarah is on two other shows: filled, and it says so'),await toast());
  await p.evaluate(()=>document.querySelectorAll('.toast').forEach(t=>t.remove())); await p.click(at('2027-casa',0,0,1)); await p.waitForTimeout(100); ok(await p.evaluate(()=>document.getElementById('pickdays').hidden),T('one open day left: the box looks as it did before')); await p.evaluate(()=>__log.splice(0)); await pick('Alec');
  ok(eq(await names('2027-casa',0,0),['Sarah','Alec'])&&/Alec is also at Chandler Fashion Center on Sun 4\/25/.test(await toast())&&eq(await p.evaluate(()=>__log),['set_slot']),T('one day, through set_slot, and the mall is named'),await toast());
  // one-day pick on a spot someone took while the box was open
  await p.click(at('2027-one',0,0,0)); await p.evaluate(()=>{__T.events[2].data.booths[0].shifts[0].slots[0]={rep:'Matt A.',ft:[]};__fire('events');}); await p.waitForTimeout(250); await pick('Craig');
  ok(eq(await names('2027-one',0,0),['Matt A.'])&&/Matt A\. was just put in that spot/.test(await toast()),T('a one-day show taken while the box was open: Matt stays'),[await names('2027-one',0,0),await toast()]);
  // a filled cell still swaps one person; no shift is one day
  await p.click(at('2027-fair',0,0,1)); await p.waitForTimeout(100); ok(await p.evaluate(()=>document.getElementById('pickdays').hidden),T('a cell with a name: no day buttons')); await pick('Craig'); ok(eq(await names('2027-fair',0,0),['','Craig','Sarah','Sarah','']),T('and only that day changes'),await names('2027-fair',0,0));
  await p.evaluate(()=>{__T.events[0].data.booths[1].shifts[1].slots=[0,1,2].map(()=>({rep:'',ft:[]}));__fire('events');}); await p.waitForTimeout(250); await p.click(at('2027-mesa',1,1,2)); await p.waitForTimeout(100); await p.locator('#pickutil .pickrow',{hasText:'No shift on Sun only'}).click(); await p.waitForTimeout(300);
  ok(eq(await names('2027-mesa',1,1),['','','__X__']),T('"No shift on Sun only" closes just Sunday'),await names('2027-mesa',1,1));
  await p.evaluate(()=>{const d=[],w=[];for(let i=0;i<11;i++){const x=new Date(2027,3,22+i);w.push(x.getFullYear()+'-'+String(x.getMonth()+1).padStart(2,'0')+'-'+String(x.getDate()).padStart(2,'0'));d.push(x.toLocaleDateString('en-US',{weekday:'long'}));}
    Object.assign(__T.events[3].data,{days:d,dates:w,startDate:w[0],endDate:w[10],booths:[{label:'',days:d,dates:w,shifts:[{label:'Shift 1',slots:d.map(()=>({rep:'',ft:[]}))}]}]});__fire('events');}); await p.waitForTimeout(300);
  await p.click(at('2027-fair',0,0,1)); await p.waitForTimeout(250); await shot(`${OUT}eleven-${W_}.png`); await pick('Kendall');
  ok((await names('2027-fair',0,0)).every(n=>n==='Kendall')&&/Thu 4\/22, Fri 4\/23/.test(await toast()),T('an eleven-day fair: all eleven, dates in the message'),await toast());
  await p.click(at('2027-mesa',1,1,0)); await p.waitForTimeout(100); await p.evaluate(()=>{__T.events[0].data.booths[1].shifts.unshift({label:'Shift 0',slots:[0,1,2].map(()=>({rep:'',ft:[]}))});__fire('events');}); await p.waitForTimeout(250); await pick('Craig');
  ok(!JSON.stringify(await p.evaluate(()=>__T.events[0].data.booths[1])).includes('Craig')&&/just changed on another screen.*\[red\]/.test(await toast()),T('a shift row added above while the box is open: nothing saved, it says so'),await toast());
  // another screen changes the show while the box is open (found in review, 2026-12-18): nothing lands on, or comes off, the wrong person
  const mesaB=async(...rs)=>{ await p.evaluate(rs=>{ document.querySelectorAll('.toast').forEach(t=>t.remove()); __T.events[0].data.booths[1].shifts=rs.map((r,i)=>({label:'Shift '+(i+1),slots:r.map(x=>({rep:x,ft:[]}))})); __fire('events'); },rs); await p.waitForTimeout(250); };
  const all=()=>p.evaluate(()=>__T.events[0].data.booths[1].shifts.map(s=>s.slots.map(x=>x.rep||'-').join(',')).join(' / ')), fire=f=>p.evaluate(f).then(()=>p.waitForTimeout(250));
  const util=async t=>{ await p.locator('#pickutil .pickrow',{hasText:t}).first().click(); await p.waitForTimeout(300); };
  await mesaB(['Zach','Zach','Zach'],['Craig','Craig','Craig'],['Matt A.','Matt A.','Matt A.']); await p.click(at('2027-mesa',1,1,0));
  await fire(()=>{__T.events[0].data.booths[1].shifts.shift();__fire('events');}); await util('Remove Craig');
  ok(await all()==='Craig,Craig,Craig / Matt A.,Matt A.,Matt A.'&&/just changed on another screen.*\[red\]/.test(await toast()),T('row above removed, then "Remove Craig": Matt is not taken off'),[await all(),await toast()]);
  await mesaB(['','','']); await p.click(at('2027-mesa',1,0,0)); await fire(()=>{__T.events[0].data.booths[1].shifts[0].slots[0].rep='Matt A.';__fire('events');}); await util('No shift on Fri only');
  ok(await all()==='Matt A.,-,-'&&/Matt A\. was just put in that spot/.test(await toast()),T('Matt lands on Friday, then "No shift on Fri only": Matt stays'),[await all(),await toast()]);
  await mesaB(['','','']); await p.click(at('2027-mesa',1,0,0)); await fire(()=>{__T.events[0].data.booths[1].shifts[0].slots[0].rep='Matt A.';__fire('events');}); await p.keyboard.type('x'); await p.locator('#picklist .use').click(); await p.waitForTimeout(300);
  ok(await all()==='Matt A.,-,-'&&/Matt A\. was just put in that spot/.test(await toast()),T('the same with a typed "x"'),[await all(),await toast()]);
  await mesaB(['Craig','Craig','Craig']); await p.click(at('2027-mesa',1,0,0)); await fire(()=>{__T.events[0].data.booths[1].shifts[0].slots[0].rep='Matt A.';__fire('events');}); await pick('Sarah');
  ok(await all()==='Matt A.,Craig,Craig'&&/Matt A\. was just put in that spot/.test(await toast()),T('Craig became Matt, then Sarah picked: Matt stays'),[await all(),await toast()]);
  await mesaB(['Zach','Zach','Zach'],['','','']); await p.click(at('2027-mesa',1,1,0)); await fire(()=>{__T.events[0].data.booths[1].shifts.pop();__fire('events');}); await pick('Craig');
  ok(await all()==='Zach,Zach,Zach'&&/just changed on another screen.*\[red\]/.test(await toast()),T('the row itself removed, then a name picked: it says nothing was saved'),[await all(),await toast()]);
  await mesaB(['','','']); await p.click(at('2027-one',0,0,0)); await fire(()=>{__T.events.splice(2,1);__fire('events');}); await pick('Sarah');
  ok(/just removed or changed on another screen.*\[red\]/.test(await toast()),T('the show itself removed, then a name picked: it says so'),await toast());
  ok(!errs.length,T('no page errors'),errs); await ctx.close();
}
try{ await Promise.all([run(1366,768,false),run(390,844,true)]); } finally { await b.close(); srv.close(); } console.log(`${good} passed, ${bad} failed`); process.exit(bad?1:0);
