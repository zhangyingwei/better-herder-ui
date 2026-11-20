import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle',t:'.tc-body'},b:{d:'b-rail-team',e:'.tb-entry',t:'.pt-side'},c:{d:'c-pill-overlay',e:'.c-pill',t:'.c-pop'}};
const br=await chromium.launch(); const out={};
for(const v of ['a','b','c']){
 const ctx=await br.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'}); const p=await ctx.newPage();
 await p.goto(`${B}/${V[v].d}/index.html?clean=1`,{waitUntil:'networkidle'}); await p.waitForTimeout(250);
 await p.click(V[v].e); await p.waitForTimeout(300);
 out[v]=await p.evaluate((sel)=>{
   const els=[...document.querySelectorAll(sel)];
   return els.map(el=>{const cs=getComputedStyle(el); return {cls:el.className,transition:cs.transitionDuration,animation:cs.animationDuration};}).slice(0,3);
 },V[v].t);
 await ctx.close();
}
await br.close(); console.log(JSON.stringify(out,null,2));
