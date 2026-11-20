import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle'},b:{d:'b-rail-team',e:'.tb-entry'},c:{d:'c-pill-overlay',e:'.c-pill'}};
const br=await chromium.launch(); const out={};
for(const v of ['a','b','c']){
 out[v]={};
 for(const [w,h] of [[390,844],[320,568]]){
  const ctx=await br.newContext({viewport:{width:w,height:h}});const p=await ctx.newPage();
  await p.goto(`${B}/${V[v].d}/index.html?clean=1`,{waitUntil:'networkidle'});await p.waitForTimeout(300);
  out[v][w]=await p.evaluate((sel)=>{const el=document.querySelector(sel);const r=el.getBoundingClientRect();const hit=(x,y)=>{const e=document.elementFromPoint(x,y);return !!e&&(e===el||el.contains(e));};const pill=document.querySelector('.c-pill');return{h:Math.round(r.height),w:Math.round(r.width),above4:pill?hit(pill.getBoundingClientRect().left+20,pill.getBoundingClientRect().top-4):null,below4:pill?hit(pill.getBoundingClientRect().left+20,pill.getBoundingClientRect().bottom+4):null};},V[v].e);
  await ctx.close();
 }
}
await br.close(); console.log(JSON.stringify(out,null,2));
