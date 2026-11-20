import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const br=await chromium.launch(); const ctx=await br.newContext({viewport:{width:320,height:568}}); const p=await ctx.newPage();
await p.goto('http://127.0.0.1:4400/docs/prototypes/team-display/c-pill-overlay/index.html?clean=1',{waitUntil:'networkidle'}); await p.waitForTimeout(300);
await p.click('.c-pill'); await p.waitForTimeout(400);
console.log(JSON.stringify(await p.evaluate(()=>{
 const root=document.querySelector('#c-overlay');
 const items=[]; root.querySelectorAll('*').forEach(el=>{const r=el.getBoundingClientRect(); if(!r.width||!r.height)return; if(el.scrollWidth>el.clientWidth+1){const cs=getComputedStyle(el);items.push({tag:el.tagName,cls:el.className?.toString().slice(0,40),text:(el.innerText||el.textContent||'').trim().replace(/\s+/g,' ').slice(0,50),sw:el.scrollWidth,cw:el.clientWidth,ov:cs.overflowX,ell:cs.textOverflow});}});
 return {items:items.slice(0,20),count:items.length};
}),null,2));
await br.close();
