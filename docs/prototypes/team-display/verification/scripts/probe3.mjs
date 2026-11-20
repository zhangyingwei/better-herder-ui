import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const BASE='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{dir:'a-collapsible-card',entry:'.tc-toggle'},b:{dir:'b-rail-team',entry:'.tb-entry'},c:{dir:'c-pill-overlay',entry:'.c-pill'}};
const b=await chromium.launch(); const out={};
for (const v of ['a','b','c']) {
  const ctx=await b.newContext({viewport:{width:390,height:844}}); const p=await ctx.newPage();
  await p.goto(`${BASE}/${V[v].dir}/index.html?clean=1`,{waitUntil:'networkidle'}); await p.waitForTimeout(300);
  await p.click(V[v].entry); await p.waitForTimeout(400);
  out[v]=await p.evaluate(()=>{
    const root=[...document.querySelectorAll('[data-team-ui]')].find(e=>e.getClientRects().length);
    const sel={a:['.tc-summary','.tc-result','.tc-group-head','.tc-name','.tc-role','.tc-state'],b:['.tb-stats b','.tb-filter','.tb-group-head','.tb-row-name','.tb-row-role','.tb-state'],c:['.c-head-meta','.c-seg button','.c-group-head','.c-row-name','.c-row-meta','.c-row-status']}[ 'a' ] || [];
    const isA=document.querySelector('.tc-card, .tc-toggle');
    const klasses= isA?['.tc-summary','.tc-result','.tc-group-head','.tc-name','.tc-role','.tc-state']: document.querySelector('.tb-entry')?['.tb-stats b','.tb-filter','.tb-group-head','.tb-row-name','.tb-row-role','.tb-state']:['.c-head-meta','.c-seg button','.c-group-head','.c-row-name','.c-row-meta','.c-row-status'];
    const sizes={};
    klasses.forEach(k=>{const el=root.querySelector(k); if(el) sizes[k]={fs:getComputedStyle(el).fontSize,fw:getComputedStyle(el).fontWeight,fvn:getComputedStyle(el).fontVariantNumeric};});
    const rows=[...root.querySelectorAll('[data-member]')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return{key:e.dataset.member,t:Math.round(r.top),b:Math.round(r.bottom),h:Math.round(r.height)}});
    const overlaps=[];
    for(let i=0;i<rows.length;i++) for(let j=i+1;j<rows.length;j++){ const a=rows[i],c=rows[j]; const ov=Math.min(a.b,c.b)-Math.max(a.t,c.t); if(ov>2) overlaps.push([a.key,c.key,ov]); }
    const summary=root.querySelector('.tc-summary')?.textContent.replace(/\s+/g,' ').trim();
    const totalVisible=(root.innerText.match(/\b14\b/g)||[]).length;
    return {sizes,overlaps,summary,totalVisible,rowCount:rows.length};
  });
  await ctx.close();
}
await b.close(); console.log(JSON.stringify(out,null,2));
