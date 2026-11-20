import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const br=await chromium.launch(); const out={};
for(const w of [390,320]){
 const ctx=await br.newContext({viewport:{width:w,height:w===390?844:568}}); const p=await ctx.newPage();
 await p.goto('http://127.0.0.1:4400/docs/prototypes/team-display/c-pill-overlay/index.html?clean=1',{waitUntil:'networkidle'}); await p.waitForTimeout(300);
 await p.click('.c-pill'); await p.waitForTimeout(400);
 out[w]=await p.evaluate(()=>{
  const rows=[...document.querySelectorAll('#c-overlay [data-member]')].filter(e=>e.getClientRects().length).map(e=>{const r=e.getBoundingClientRect();return{k:e.dataset.member,t:r.top,b:r.bottom,h:Math.round(r.height)}});
  const ov=[]; for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){const a=rows[i],c=rows[j];const o=Math.min(a.b,c.b)-Math.max(a.t,c.t);if(o>1)ov.push([a.k,c.k,Math.round(o)]);}
  return {rowCount:rows.length,overlaps:ov,heights:[...new Set(rows.map(r=>r.h))],scroll:{sh:document.querySelector('#c-overlay [data-c-list]')?.scrollHeight,ch:document.querySelector('#c-overlay [data-c-list]')?.clientHeight}};
 });
 await ctx.close();
}
await br.close(); console.log(JSON.stringify(out,null,2));
