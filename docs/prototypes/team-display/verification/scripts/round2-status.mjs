import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require('/Users/zhangyw/Developer/better-herder-ui/node_modules/playwright');
const B='http://127.0.0.1:4400/docs/prototypes/team-display';
const V={a:{d:'a-collapsible-card',e:'.tc-toggle',row:'.tc-row',st:'.tc-state'},b:{d:'b-rail-team',e:'.tb-entry',row:'.tb-row',st:'.tb-state'},c:{d:'c-pill-overlay',e:'.c-pill',row:'.c-row',st:'.c-row-status'}};
const br=await chromium.launch(); const out={};
async function pg(v,q,w,h){const ctx=await br.newContext({viewport:{width:w,height:h}});const p=await ctx.newPage();const errs=[];p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});p.on('pageerror',e=>errs.push(String(e)));await p.goto(`${B}/${V[v].d}/index.html${q}`,{waitUntil:'networkidle'});await p.waitForTimeout(300);return{ctx,p,errs};}
for(const v of ['a','b','c']){
  const {ctx,p,errs}=await pg(v,'?clean=1',1440,900); await p.click(V[v].e); await p.waitForTimeout(400);
  out[v]=await p.evaluate((cfg)=>{
    const rows=[...document.querySelectorAll(cfg.row)];
    const bad=[];
    rows.forEach(r=>{const st=r.querySelector(cfg.st);const t=(st?.innerText||'').trim();const state=r.dataset.state;const expect={blocked:'等待审批',running:'运行中',submitted:'已提交（等待验收）',failed:'运行失败',closed:'已结束',unbound:'未绑定'}[state];if(expect&&!t.includes(expect))bad.push({key:r.dataset.member,state,text:t,expect});});
    const text=document.querySelector('[data-team-ui]').innerText;
    return {n:rows.length,bad,hasComplete:/完成/.test(text),backend:(rows.find(r=>r.dataset.member==='backend')?.innerText||'').replace(/\s+/g,' '),submitted:(rows.find(r=>r.dataset.member==='qa')?.innerText||'').replace(/\s+/g,' '),ops:(rows.find(r=>r.dataset.member==='ops')?.innerText||'').replace(/\s+/g,' '),unbound:(rows.find(r=>r.dataset.member==='contract')?.innerText||'').replace(/\s+/g,' ')};
  },V[v]);
  out[v].mobileRows={};
  for(const [w,h] of [[390,844],[320,568]]){
    const {ctx:cx2,p:p2}=await pg(v,'?clean=1',w,h); await p2.click(V[v].e); await p2.waitForTimeout(350);
    out[v].mobileRows[w]=await p2.evaluate((row)=>{const rs=[...document.querySelectorAll(row)].filter(e=>e.getClientRects().length).map(e=>Math.round(e.getBoundingClientRect().height));return{min:Math.min(...rs),max:Math.max(...rs),n:rs.length};},V[v].row);
    await cx2.close();
  }
  out[v].errs=errs; await ctx.close();
}
await br.close(); const fs=await import('node:fs/promises'); await fs.writeFile('docs/prototypes/team-display/verification/scripts/probe-status.json',JSON.stringify(out,null,2)); console.log(JSON.stringify(out,null,2));
