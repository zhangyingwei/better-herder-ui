import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:'a-collapsible-card',b:'b-rail-team',c:'c-pill-overlay'};
const br=await chromium.launch(); const out={};
for(const v of ['a','b','c']){
 const ctx=await br.newContext({viewport:{width:1440,height:900}}); const p=await ctx.newPage(); const errs=[];
 p.on('pageerror',e=>errs.push(String(e)));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
 await p.goto(`${B}/${V[v]}/index.html`,{waitUntil:'networkidle'}); await p.waitForTimeout(300);
 await p.click('[data-pt-stress="1"]'); await p.waitForTimeout(450);
 const s40=await p.evaluate(()=>({rows:document.querySelectorAll('[data-member]').length,entry:document.querySelector('.tb-entry')?.innerText.replace(/\s+/g,' '),pill:document.querySelector('.c-pill')?.innerText.replace(/\s+/g,' '),summary:document.querySelector('.tc-summary')?.innerText.replace(/\s+/g,' ')}));
 await p.click('[data-pt-stress="0"]'); await p.waitForTimeout(350); await p.click('[data-pt-demo] [data-pt-closed]'); await p.waitForTimeout(450);
 const sc=await p.evaluate(()=>({entry:document.querySelector('.tb-entry')?.innerText.replace(/\s+/g,' '),pill:document.querySelector('.c-pill')?.innerText.replace(/\s+/g,' '),summary:document.querySelector('.tc-summary')?.innerText.replace(/\s+/g,' ')}));
 out[v]={s40,sc,errs}; await ctx.close();
}
await br.close(); console.log(JSON.stringify(out,null,2));
