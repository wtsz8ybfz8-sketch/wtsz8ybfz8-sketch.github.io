// Touch test for Film Lab at iPhone sizes: every control must be reachable by a finger, at least 44 x 44, and must respond to a real tap.
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('/opt/node22/lib/node_modules/playwright');
const [,, url, out] = process.argv; const P='/mnt/project-files/film-lab-test/';
const b = await chromium.launch({executablePath:'/tmp/chromium', args:(await import('@sparticuz/chromium')).default.args});
const fails=[], notes=[];
for (const [w,h,tag] of [[375,667,'iPhone SE'],[390,844,'iPhone 14'],[430,932,'iPhone Pro Max']]) {
  const ctx = await b.newContext({ viewport:{width:w,height:h}, deviceScaleFactor:3, hasTouch:true, isMobile:true,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  const p = await ctx.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(e.message));
  const cdp = await ctx.newCDPSession(p);
  const tapEl = async (sel) => { await p.$eval(sel, e=>e.scrollIntoView({block:'nearest',inline:'nearest'})); const r=await p.locator(sel).first().boundingBox(); await p.touchscreen.tap(r.x+r.width/2, r.y+r.height/2); await p.waitForTimeout(250); };
  // one photo: the photo must stay on screen, big, in every tool, and redevelop in place when a film is tapped
  await p.goto(url); await p.setInputFiles('#pick',[P+'phone-test.jpg']);
  await p.waitForFunction(()=>document.querySelector('#after').naturalWidth>0,null,{timeout:120000}); await p.waitForTimeout(800);
  let box0=null;
  for (const t of ['camera','film','light','lab','extras','frame']) {
    await tapEl(`.tool[data-t=${t}]`); await p.waitForTimeout(200);
    const s = await p.evaluate(()=>{ const r=document.querySelector('#stage').getBoundingClientRect(), a=document.querySelector('#after'); return {top:Math.round(r.top),h:Math.round(r.height),w:Math.round(r.width),nat:a.naturalWidth,vis:getComputedStyle(a).visibility}; });
    if (s.h < h*0.35 || !s.nat) fails.push(`${tag}: one photo, ${t} tool: photo area is ${s.h}px tall (needs at least ${Math.round(h*0.35)}px)`);
    if (box0 && (Math.abs(s.top-box0.top)>1 || Math.abs(s.h-box0.h)>1)) fails.push(`${tag}: one photo: the photo moved or resized when opening ${t} (${box0.h}px -> ${s.h}px)`);
    box0 = box0 || s; notes.push(`${tag}: one photo, ${t}: photo ${s.w}x${s.h}`);
    await p.screenshot({path:`${out}/${tag.replace(/ /g,'')}-one-${t}.png`});
  }
  await tapEl('.tool[data-t=film]');
  { const src0=await p.getAttribute('#after','src'); const k=await p.$eval('#strip', s=>[...s.querySelectorAll('.frame[data-k]')].find(f=>f.getAttribute('aria-pressed')!=='true').dataset.k);
    await tapEl(`#strip .frame[data-k="${k}"]`); try { await p.waitForFunction((s0)=>document.querySelector('#after').src!==s0 && !document.querySelector('#stage').classList.contains('busy'), src0, {timeout:60000}); } catch { fails.push(`${tag}: one photo: tapping a film did not redevelop the photo`); }
    await p.screenshot({path:`${out}/${tag.replace(/ /g,'')}-one-film-after-tap.png`}); }
  await p.goto(url); await p.setInputFiles('#pick',[P+'phone-test.jpg',P+'dark-night.jpg']);
  await p.waitForFunction(()=>document.querySelector('#after').src,null,{timeout:120000}); await p.waitForTimeout(1000);
  const sweep = (label) => p.evaluate((label) => { const out=[];
    for (const e of document.querySelectorAll('.edit button, .edit input, .sheet.open button')) {
      if (!e.getClientRects().length) continue;
      e.scrollIntoView({block:'nearest',inline:'nearest'}); const r=e.getBoundingClientRect(); const cx=r.left+r.width/2, cy=r.top+r.height/2;
      const hit=document.elementFromPoint(cx,cy), reach = cx>=0&&cx<=innerWidth&&cy>=0&&cy<=innerHeight && hit && (hit===e||e.contains(hit));
      const sheetOpen=!!document.querySelector('.sheet.open'); if (sheetOpen && !e.closest('.sheet')) continue;
      const name=(e.id?'#'+e.id:'')+(e.dataset.v?`${e.parentElement.dataset.key}=${e.dataset.v}`:'')+(e.dataset.k?`film ${e.dataset.k}`:'')+(e.dataset.t?`tab ${e.dataset.t}`:'')+(e.dataset.i?`photo ${e.dataset.i}`:'');
      if (!reach || r.width<44 || r.height<44) out.push(`${label}: ${name} ${Math.round(r.width)}x${Math.round(r.height)}${reach?'':' covered by '+(hit?(hit.id||hit.className||hit.tagName):'nothing')}`);
    } return out; }, label);
  for (const t of ['camera','film','light','lab','extras','frame']) {
    await tapEl(`.tool[data-t=${t}]`);
    if (await p.getAttribute(`.tool[data-t=${t}]`,'aria-selected')!=='true') fails.push(`${tag}: ${t} tab did not open on a tap`);
    (await sweep(t)).forEach(x=>fails.push(`${tag}: ${x}`));
    // tap one option in every row, last rows included, and check it took
    const rows = await p.$$eval('#panel .opts', rs=>rs.map(r=>r.dataset.key));
    for (const k of rows) { if (k==='body') continue;
      const v = await p.$eval(`#panel .opts[data-key="${k}"]`, r=>{ const o=[...r.querySelectorAll('.opt')].find(o=>o.getAttribute('aria-pressed')!=='true'); return o&&o.dataset.v; });
      if (!v) continue; await tapEl(`#panel .opts[data-key="${k}"] .opt[data-v="${v}"]`);
      if (await p.getAttribute(`#panel .opts[data-key="${k}"] .opt[data-v="${v}"]`,'aria-pressed')!=='true') fails.push(`${tag}: tapping ${k}=${v} did nothing`);
      await tapEl(`#undo`); }
    for (const id of await p.$$eval('#panel input[type=range]', rs=>rs.map(r=>r.id))) {
      await p.$eval('#'+id, e=>e.scrollIntoView({block:'nearest'})); const r=await p.locator('#'+id).boundingBox(); const y=r.y+r.height/2;
      const before=await p.inputValue('#'+id);
      const pt=(x)=>[{x,y,id:1}];
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:pt(r.x+r.width*0.5)});
      for (const f of [0.6,0.7,0.8]) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:pt(r.x+r.width*f)});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); await p.waitForTimeout(300);
      const after=await p.inputValue('#'+id); const mn=+(await p.getAttribute('#'+id,'min')), mx=+(await p.getAttribute('#'+id,'max'));
      const frac=(after-mn)/(mx-mn); if (!(frac>0.7)) fails.push(`${tag}: dragging the ${id} slider did not move it (${before} -> ${after})`); else notes.push(`${tag}: ${id} slider drag ${before} -> ${after}`);
      await tapEl('#undo');
    }
    if (t==='film') { const k=await p.$eval('#strip', s=>{const f=[...s.querySelectorAll('.frame[data-k]')].find(f=>f.getAttribute('aria-pressed')!=='true'); return f.dataset.k;});
      await tapEl(`#strip .frame[data-k="${k}"]`); if (await p.getAttribute(`#strip .frame[data-k="${k}"]`,'aria-pressed')!=='true') fails.push(`${tag}: tapping film ${k} did nothing`); await tapEl('#undo'); }
    const ph=await p.evaluate(()=>{const pn=document.querySelector('#panel');return pn.scrollHeight-pn.clientHeight}); if (ph>0) notes.push(`${tag}: ${t} panel scrolls ${ph}px`);
    await p.screenshot({path:`${out}/${tag.replace(/ /g,'')}-${t}.png`});
  }
  // camera row, top bar, photo strip
  await tapEl('.tool[data-t=camera]'); const cam=await p.$eval('#strip', r=>[...r.querySelectorAll('.frame[data-b]')].at(-1).dataset.b);
  await tapEl(`#strip .frame[data-b="${cam}"]`); await p.waitForTimeout(300); if (await p.getAttribute(`#strip .frame[data-b="${cam}"]`,'aria-pressed')!=='true') fails.push(`${tag}: last camera did not take a tap`);
  await tapEl('#undo'); await tapEl('#star'); if (await p.getAttribute('#star','aria-pressed')!=='true') fails.push(`${tag}: star did not take a tap`);
  await tapEl('#split'); if (await p.getAttribute('#split','aria-pressed')!=='true') fails.push(`${tag}: split did not take a tap`); await tapEl('#split');
  await tapEl('.shot[data-i="1"]'); if (await p.getAttribute('.shot[data-i="1"]','aria-current')!=='true') fails.push(`${tag}: photo 2 did not take a tap`);
  // export sheet
  await tapEl('#export'); if (!(await p.isVisible('#sheet .in'))) fails.push(`${tag}: export did not open`);
  (await sweep('export')).forEach(x=>fails.push(`${tag}: ${x}`));
  await tapEl('.size[data-k=story]'); if (await p.getAttribute('.size[data-k=story]','aria-pressed')!=='true') fails.push(`${tag}: story size did not take a tap`);
  await tapEl('#fit .opt[data-v=fill]'); if (await p.getAttribute('#fit .opt[data-v=fill]','aria-pressed')!=='true') fails.push(`${tag}: fill did not take a tap`);
  await p.screenshot({path:`${out}/${tag.replace(/ /g,'')}-export.png`});
  await tapEl('#exClose'); if (await p.isVisible('#sheet .in')) fails.push(`${tag}: export did not close`);
  await tapEl('#photos'); if (await p.evaluate(()=>document.body.dataset.step)!=='start') fails.push(`${tag}: Photos did not go back`);
  errs.forEach(e=>fails.push(`${tag}: page error ${e}`)); await ctx.close();
}
console.log(notes.join('\n')); console.log('TOUCH FAILS '+fails.length); fails.forEach(f=>console.log(' - '+f));
await b.close(); process.exit(fails.length?1:0);
