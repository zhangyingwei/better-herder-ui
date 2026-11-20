import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle',row:'.tc-row'},b:{d:'b-rail-team',e:'.tb-entry',row:'.tb-row'},c:{d:'c-pill-overlay',e:'.c-pill',row:'.c-row'}};
const br=await chromium.launch(); const out={};
async function pg(v,q,w=1440,h=900){const ctx=await br.newContext({viewport:{width:w,height:h}});const p=await ctx.newPage();const errs=[];p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});p.on('pageerror',e=>errs.push(String(e)));await p.goto(`${B}/${V[v].d}/index.html${q}`,{waitUntil:'networkidle'});await p.waitForTimeout(300);return{ctx,p,errs};}
for(const v of ['a','b','c']){
  const {ctx,p,errs}=await pg(v,'?clean=1');
  await p.click(V[v].e); await p.waitForTimeout(400);
  out[v]={};
  out[v].rows44=await p.evaluate(()=>{const rs=[...document.querySelectorAll('[data-member]')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return{h:Math.round(r.height),w:Math.round(r.width)}});return{minH:Math.min(...rs.map(r=>r.h)),maxH:Math.max(...rs.map(r=>r.h)),n:rs.length};});
  await p.locator(`${V[v].row}[data-member="backend"]`).click(); await p.waitForTimeout(400);
  out[v].member={title:await p.evaluate(()=>document.querySelector('.pt-side-titles strong')?.textContent||''),sub:await p.evaluate(()=>document.querySelector('.pt-side-titles span')?.textContent||''),textarea:await p.evaluate(()=>document.querySelector('.pt-side textarea')?.disabled)};
  await p.click('.pt-side-back'); await p.waitForTimeout(350);
  out[v].afterBack=await p.evaluate(()=>({title:document.querySelector('.pt-side-titles strong')?.textContent||'',sideHidden:document.querySelector('.pt-side')?.hidden,activeMember:document.activeElement?.dataset?.member||'',activeClass:document.activeElement?.className?.toString().slice(0,30)}));
  // close team, focus entry via Tab, Enter, Esc
  const isOpen=()=>p.evaluate((k)=>{if(k==='a')return document.querySelector('.tc-toggle')?.getAttribute('aria-expanded')==='true';if(k==='b')return document.querySelector('.tb-entry')?.getAttribute('aria-expanded')==='true';return document.querySelector('#c-overlay')?.hidden===false;},v);
  for(let i=0;i<3&&await isOpen();i++){await p.keyboard.press('Escape');await p.waitForTimeout(250);}
  await p.evaluate(()=>document.activeElement?.blur?.());
  const trail=[];let found=false;
  for(let i=0;i<60;i++){await p.keyboard.press('Tab');const info=await p.evaluate(()=>({tag:document.activeElement?.tagName,cls:document.activeElement?.className?.toString().slice(0,30),member:document.activeElement?.dataset?.member||''}));trail.push(info);if(await p.evaluate((s)=>document.activeElement===document.querySelector(s),V[v].e)){found=true;break;}}
  out[v].tab={found,steps:trail.length,trail:trail.slice(0,8)};
  await p.keyboard.press('Enter'); await p.waitForTimeout(400);
  out[v].enter={expanded:await p.getAttribute(V[v].e,'aria-expanded'),overlay:await p.evaluate((k)=>k==='c'?document.querySelector('#c-overlay')?.hidden===false:null,v)};
  await p.keyboard.press('Escape'); await p.waitForTimeout(350);
  out[v].esc={activeIsEntry:await p.evaluate((s)=>document.activeElement===document.querySelector(s),V[v].e),activeClass:await p.evaluate(()=>document.activeElement?.className?.toString().slice(0,30)),expanded:await p.getAttribute(V[v].e,'aria-expanded')};
  out[v].errors=errs;
  await ctx.close();
}
// A 1100 with side open total
{
 const {ctx,p,errs}=await pg('a','?clean=1',1100,800);
 await p.click('.tc-toggle');await p.waitForTimeout(350);
 await p.locator('.tc-row[data-member="backend"]').click();await p.waitForTimeout(400);
 out.a1100side=await p.evaluate(()=>{const el=document.querySelector('[data-tc-total]');const r=el.getBoundingClientRect();return{text:el.textContent,w:Math.round(r.width),visible:r.width>4,cardW:Math.round(document.querySelector('[data-team-ui]').getBoundingClientRect().width)};});
 out.a1100side.errs=errs; await ctx.close();
}
// 40 unique + B filter counts at 320
for(const v of ['a','b','c']){
 const {ctx,p,errs}=await pg(v,'?clean=1&members=40',320,568);
 await p.click(V[v].e);await p.waitForTimeout(400);
 out[`${v}40`]=await p.evaluate(()=>({rows:[...document.querySelectorAll('[data-member]')].length,unique:new Set([...document.querySelectorAll('[data-member]')].map(e=>e.dataset.member)).size,filterNums:[...document.querySelectorAll('.tb-filter-n')].map(e=>({text:e.textContent,display:getComputedStyle(e).display}))}));
 out[`${v}40`].errs=errs; await ctx.close();
}
await br.close(); const fs=await import('node:fs/promises'); await fs.writeFile('docs/prototypes/team-display/verification/scripts/probe-keyboard.json',JSON.stringify(out,null,2)); console.log(JSON.stringify(out,null,2));
