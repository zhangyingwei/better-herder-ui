import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle'},b:{d:'b-rail-team',e:'.tb-entry'},c:{d:'c-pill-overlay',e:'.c-pill'}};
const VP={1440:[1440,900],1100:[1100,800],390:[390,844],320:[320,568]};
const br=await chromium.launch(); const out={};
async function page(v,q,w,h){const ctx=await br.newContext({viewport:{width:w,height:h}});const p=await ctx.newPage();const errs=[];p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});p.on('pageerror',e=>errs.push(String(e)));await p.goto(`${B}/${V[v].d}/index.html${q}`,{waitUntil:'networkidle'});await p.waitForTimeout(300);return{ctx,p,errs};}
out.aTotals={};
for(const [vp,[w,h]] of Object.entries(VP)){
  for(const stress of [false,true]){
    const {ctx,p,errs}=await page('a',stress?'?clean=1&members=40':'?clean=1',w,h);
    const m=()=>p.evaluate(()=>{const el=document.querySelector('[data-tc-total]');if(!el)return null;const r=el.getBoundingClientRect();return{text:el.textContent,w:Math.round(r.width),visible:r.width>4,sw:el.scrollWidth,cw:el.clientWidth,fs:getComputedStyle(el).fontSize,scrollRegion:!!el.closest('.tc-list')};});
    const collapsed=await m();
    await p.click('.tc-toggle'); await p.waitForTimeout(400);
    const open=await m();
    out.aTotals[`${stress?'40':'14'}-${vp}`]={collapsed,open,errs};
    await ctx.close();
  }
}
// C fade / height / pill
out.c={};
for(const [vp,[w,h]] of [['1440',VP[1440]],['1100',VP[1100]]]){
  const {ctx,p,errs}=await page('c','?clean=1&members=40',w,h);
  await p.click('.c-pill'); await p.waitForTimeout(450);
  const m=()=>p.evaluate(()=>{const pop=document.querySelector('.c-pop');const list=pop?.querySelector('[data-c-list]');const fade=pop?.querySelector('.c-fade');const r=pop?.getBoundingClientRect();return{popH:r?Math.round(r.height):null,popW:r?Math.round(r.width):null,top:r?Math.round(r.top):null,bottom:r?Math.round(r.bottom):null,list:list?{sh:list.scrollHeight,ch:list.clientHeight,st:list.scrollTop}:null,scrollable:pop?.classList.contains('c-scrollable'),atBottom:pop?.classList.contains('c-at-bottom'),fade:fade?getComputedStyle(fade).opacity:null,pageH:document.documentElement.scrollWidth>innerWidth+1};});
  const top=await m();
  await p.evaluate(()=>{const l=document.querySelector('.c-pop [data-c-list]');if(l)l.scrollTop=l.scrollHeight;});await p.waitForTimeout(350);
  const bottom=await m();
  out.c[vp]={top,bottom,errs};
  await ctx.close();
}
out.cPillMobile={};
for(const [vp,[w,h]] of [['390',VP[390]],['320',VP[320]]]){
  for(const stress of [false,true]){
    const {ctx,p,errs}=await page('c',stress?'?clean=1&members=40':'?clean=1',w,h);
    out.cPillMobile[`${stress?'40':'14'}-${vp}`]=await p.evaluate(()=>{const pill=document.querySelector('.c-pill');const r=pill.getBoundingClientRect();return{text:pill.innerText.replace(/\s+/g,' '),w:Math.round(r.width),sw:pill.scrollWidth,cw:pill.clientWidth,pageH:document.documentElement.scrollWidth>innerWidth+1,composerW:Math.round(document.querySelector('.pt-composer').getBoundingClientRect().width)};});
    out.cPillMobile[`${stress?'40':'14'}-${vp}`].errs=errs;
    await ctx.close();
  }
}
await br.close();
const fs=await import('node:fs/promises');
await fs.writeFile('docs/prototypes/team-display/verification/scripts/probe-round2.json',JSON.stringify(out,null,2));
console.log(JSON.stringify(out,null,2));
