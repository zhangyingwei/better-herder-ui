import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle',row:'.tc-row'},b:{d:'b-rail-team',e:'.tb-entry',row:'.tb-row'},c:{d:'c-pill-overlay',e:'.c-pill',row:'.c-row'}};
const br=await chromium.launch(); const out={};
for(const v of ['a','b','c']){
 const ctx=await br.newContext({viewport:{width:1440,height:900}}); const p=await ctx.newPage();
 const errs=[]; p.on('pageerror',e=>errs.push(String(e))); p.on('console',m=>{if(m.type()==='error') errs.push(m.text())});
 await p.goto(`${B}/${V[v].d}/index.html`,{waitUntil:'networkidle'}); await p.waitForTimeout(300);
 const demoVisible=await p.locator('[data-pt-demo]').isVisible();
 await p.click('[data-pt-stress="1"]'); await p.waitForTimeout(500);
 const after40=await p.evaluate(()=>({entry:document.querySelector('.tb-entry')?.innerText.replace(/\s+/g,' '),pill:document.querySelector('.c-pill')?.innerText.replace(/\s+/g,' '),summary:document.querySelector('.tc-summary')?.innerText.replace(/\s+/g,' '),demo:document.querySelector('[data-pt-demo]')?.innerText.replace(/\s+/g,' ')}));
 await p.click('[data-pt-stress="0"]'); await p.waitForTimeout(400);
 await p.click('[data-pt-demo] [data-pt-closed]'); await p.waitForTimeout(500);
 const afterClosed=await p.evaluate(()=>({entry:document.querySelector('.tb-entry')?.innerText.replace(/\s+/g,' '),pill:document.querySelector('.c-pill')?.innerText.replace(/\s+/g,' '),summary:document.querySelector('.tc-summary')?.innerText.replace(/\s+/g,' ')}));
 out[v]={demoVisible,after40,afterClosed,errs};
 await ctx.close();
}
// ?open=backend
const opened={};
for(const v of ['a','b','c']){
 const ctx=await br.newContext({viewport:{width:1440,height:900}}); const p=await ctx.newPage();
 await p.goto(`${B}/${V[v].d}/index.html?clean=1&open=backend`,{waitUntil:'networkidle'}); await p.waitForTimeout(500);
 opened[v]=await p.evaluate(()=>({sideHidden:document.querySelector('.pt-side')?.hidden,title:document.querySelector('.pt-side-titles strong')?.textContent||'',disabled:document.querySelector('.pt-side textarea')?.disabled}));
 await ctx.close();
}
console.log(JSON.stringify({...out,openParam:opened},null,2));
await br.close();
