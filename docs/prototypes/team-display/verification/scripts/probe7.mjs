import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle'},b:{d:'b-rail-team',e:'.tb-entry'},c:{d:'c-pill-overlay',e:'.c-pill'}};
const br=await chromium.launch(); const out={};
for(const v of ['a','b','c']){
 const ctx=await br.newContext({viewport:{width:320,height:568}}); const p=await ctx.newPage();
 await p.goto(`${B}/${V[v].d}/index.html?clean=1`,{waitUntil:'networkidle'}); await p.waitForTimeout(300);
 await p.click(V[v].e); await p.waitForTimeout(400);
 out[v]=await p.evaluate(()=>{
  const root=[...document.querySelectorAll('[data-team-ui]')].find(e=>e.getClientRects().length);
  const rows=[...root.querySelectorAll('[data-member]')].filter(e=>e.getClientRects().length);
  const items=[];
  root.querySelectorAll('*').forEach(el=>{
    const r=el.getBoundingClientRect(); if(!r.width||!r.height) return;
    if(el.scrollWidth>el.clientWidth+1){
      const cs=getComputedStyle(el);
      items.push({tag:el.tagName,cls:el.className?.toString().slice(0,40),text:(el.innerText||el.textContent||'').trim().replace(/\s+/g,' ').slice(0,40),sw:el.scrollWidth,cw:el.clientWidth,ov:cs.overflowX,ell:cs.textOverflow});
    }
  });
  return {items:items.slice(0,30), count:items.length, rows:rows.length};
 });
 await ctx.close();
}
await br.close(); console.log(JSON.stringify(out,null,2));
