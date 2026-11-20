import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const br=await chromium.launch();
for(const [w,h] of [[1440,900],[1100,800],[390,844],[320,568]]){
 const ctx=await br.newContext({viewport:{width:w,height:h}}); const p=await ctx.newPage();
 await p.goto(`${B}/a-collapsible-card/index.html?clean=1`,{waitUntil:'networkidle'}); await p.waitForTimeout(300);
 const before=await p.evaluate(()=>{const c=document.querySelector('[data-team-ui]'); const r=c.getBoundingClientRect(); return {h:Math.round(r.height),w:Math.round(r.width)};});
 await p.click('.tc-toggle'); await p.waitForTimeout(450);
 const after=await p.evaluate(()=>{const c=document.querySelector('[data-team-ui]'); const r=c.getBoundingClientRect(); const body=document.querySelector('.tc-body'); const br=body.getBoundingClientRect(); return {h:Math.round(r.height),w:Math.round(r.width),bodyH:Math.round(br.height)};});
 console.log(w, JSON.stringify({before,after}));
 await ctx.close();
}
await br.close();
