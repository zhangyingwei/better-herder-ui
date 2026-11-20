import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:'a-collapsible-card',b:'b-rail-team',c:'c-pill-overlay'};
const br=await chromium.launch(); const out={};
for(const v of ['a','b','c']){
 out[v]={};
 for(const key of ['contract','observer']){
  const ctx=await br.newContext({viewport:{width:1440,height:900}}); const p=await ctx.newPage();
  await p.goto(`${B}/${V[v]}/index.html?clean=1&open=${key}`,{waitUntil:'networkidle'}); await p.waitForTimeout(500);
  out[v][key]=await p.evaluate(()=>({toast:document.querySelector('.pt-toast.show')?.textContent||'',sideHidden:document.querySelector('.pt-side')?.hidden,title:document.querySelector('.pt-side-titles strong')?.textContent||''}));
  await ctx.close();
 }
}
await br.close(); console.log(JSON.stringify(out,null,2));
