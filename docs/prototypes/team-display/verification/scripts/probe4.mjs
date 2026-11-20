import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle'},b:{d:'b-rail-team',e:'.tb-entry'},c:{d:'c-pill-overlay',e:'.c-pill'}};
const br=await chromium.launch(); const out={};
for(const v of ['a','b','c']){
 const ctx=await br.newContext({viewport:{width:1440,height:900}}); const p=await ctx.newPage();
 await p.goto(`${B}/${V[v].d}/index.html?clean=1`,{waitUntil:'networkidle'}); await p.waitForTimeout(250);
 await p.click(V[v].e); await p.waitForTimeout(400);
 out[v]=await p.evaluate(()=>{
   const roots=[...document.querySelectorAll('[data-team-ui]')];
   const root=roots.find(e=>e.getClientRects().length)||roots[0];
   const obs=root.querySelector('[data-member="observer"]');
   const con=root.querySelector('[data-member="contract"]');
   return {observer:(obs?.innerText||'').replace(/\s+/g,' '),contract:(con?.innerText||'').replace(/\s+/g,' '),paneInRoot:/pane/.test(root.innerText),sessionInRoot:/\bsession\b/.test(root.innerText)};
 });
 await ctx.close();
}
await br.close(); console.log(JSON.stringify(out,null,2));
