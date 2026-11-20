import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle'},b:{d:'b-rail-team',e:'.tb-entry'},c:{d:'c-pill-overlay',e:'.c-pill'}};
const br=await chromium.launch();
for(const v of ['a','b','c']){
 const ctx=await br.newContext({viewport:{width:1440,height:900}}); const p=await ctx.newPage();
 await p.goto(`${B}/${V[v].d}/index.html?clean=1`,{waitUntil:'networkidle'}); await p.waitForTimeout(300);
 await p.click(V[v].e); await p.waitForTimeout(400);
 if(v==='a'){ await p.evaluate(()=>{const l=document.querySelector('.tc-list'); if(l) l.scrollTop=l.scrollHeight;}); await p.waitForTimeout(300); }
 else if(v==='b'){ await p.locator('[data-tb-group="closed"]').click(); await p.waitForTimeout(300); await p.evaluate(()=>{const s=document.querySelector('[data-tb-scroll]'); if(s) s.scrollTop=s.scrollHeight;}); await p.waitForTimeout(200); }
 else { await p.locator('[data-c-ended]').click({force:true}); await p.waitForTimeout(300); await p.evaluate(()=>{const l=document.querySelector('[data-c-list]'); if(l) l.scrollTop=l.scrollHeight;}); await p.waitForTimeout(200); }
 await p.screenshot({path:`docs/prototypes/team-display/verification/shots/${v}/1440-all-states.png`});
 await ctx.close();
}
await br.close();
