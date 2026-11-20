import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle'},b:{d:'b-rail-team',e:'.tb-entry'},c:{d:'c-pill-overlay',e:'.c-pill'}};
const br=await chromium.launch();
for(const v of ['a','b','c']){
 for(const [w,h] of [[390,844],[320,568]]){
  const ctx=await br.newContext({viewport:{width:w,height:h}}); const p=await ctx.newPage();
  await p.goto(`${B}/${V[v].d}/index.html?clean=1`,{waitUntil:'networkidle'}); await p.waitForTimeout(350);
  await p.screenshot({path:`docs/prototypes/team-display/verification/shots/round2/${v}/${w}-default.png`});
  await ctx.close();
 }
}
await br.close();
