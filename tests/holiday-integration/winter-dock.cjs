// Run against an isolated preview. No backend requests leave the local host.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const origin = new URL(process.env.FAM_PREVIEW_URL || 'http://127.0.0.1:3033');
assert.ok(['localhost','127.0.0.1'].includes(origin.hostname));
(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin.origin) return route.continue();
      if (url.href === 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0') {
        if (process.env.FAM_SDK_PATH) return route.fulfill({path:process.env.FAM_SDK_PATH,
          contentType:'application/javascript',headers:{'Access-Control-Allow-Origin':'*'}});
        return route.continue();
      }
      return route.abort();
    });
    await page.goto(origin.href+'?fam-preview=sandbox&fam-demo=1&fam-holiday=fairytale');
    await page.waitForSelector('.fam-ambient-world');
    const active = page.locator('#tabbar .tab-btn.active');
    const buttons = page.locator('#tabbar .tab-btn');
    const point = async index => {
      const box = await buttons.nth(index).boundingBox();
      return [box.x+box.width/2,box.y+20];
    };
    for (const mode of ['fairytale','soviet','evening']) {
      await page.evaluate(m=>window.FAMHoliday.setMode(m),mode);
      await page.waitForSelector('.fam-ambient-world--'+mode);
      assert.equal(await page.locator('.fam-holiday-overlay').count(),1);
      assert.equal(await page.locator('.fam-ambient-world').count(),1);
      const trim = page.locator('.winter-festoon');
      assert.equal(await trim.count(),1);
      assert.equal(await trim.evaluate(el=>getComputedStyle(el).pointerEvents),'none');
      assert.ok(await trim.locator('.bulb-'+mode+':visible').count()>=5);
      assert.ok(await trim.evaluate((el,m)=>getComputedStyle(el,'::before').backgroundImage.includes('/trim/'+m+'.webp'),mode));
      const lens = page.locator('#tabbar > .fam-optical-lens');
      assert.equal(await lens.count(),1);
      await page.waitForFunction(() => {
        const c = document.querySelector('#tabbar > .fam-optical-lens');
        if (!c || c.width <= 300) return false;
        const ctx = c.getContext('2d');
        return ctx.getImageData(c.width/2,2,1,1).data[3]>0 &&
          ctx.getImageData(c.width/2,c.height/2,1,1).data[3]===0;
      });
      // A settled-only repaint leaves the bevel frozen throughout a gesture.
      const writes = await page.evaluate(async () => {
        const tile=document.querySelector('.cat-tile');
        const lens=tile.querySelector('.fam-optical-lens');
        const ctx=lens.getContext('2d');
        let writes=0;
        const paint=ctx.putImageData;
        ctx.putImageData=function(...args){ writes++; return paint.apply(this,args); };
        const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
        try {
          window.scrollTo({top:0,behavior:'instant'});
          await frame();
          for(const y of [10,20,30,40,50,45,30,15,0]){
            window.scrollTo({top:y,behavior:'instant'});
            await frame();
          }
          return writes;
        } finally { delete ctx.putImageData; }
      });
      assert.ok(writes>=6,'expected live refraction while scrolling, got '+writes);
      const search = page.locator('#searchInput');
      assert.deepEqual(await search.evaluate(el=>{
        const style=getComputedStyle(el);
        return [style.backgroundColor,style.borderTopWidth,style.backdropFilter];
      }),['rgba(0, 0, 0, 0)','0px','none']);
      await search.fill('Акварель');
      await page.locator('.fam-clear-query').tap();
      assert.equal(await search.inputValue(),'');
      assert.ok(await search.evaluate(el=>document.activeElement===el));
      await search.blur();
      await page.mouse.move(...await point(0));
      await page.mouse.down();
      await page.mouse.move(...await point(1),{steps:6});
      const drag = await page.evaluate(()=>{
        const capsule = document.querySelector('#tabIndicator').getBoundingClientRect();
        const icon = document.querySelector('[data-tab="messages"] .tab-ico').getBoundingClientRect();
        return {
          offset: Math.abs(capsule.x+capsule.width/2-icon.x-icon.width/2),
          shadow: getComputedStyle(document.querySelector('.tab-btn.active .tab-ico')).boxShadow,
          selected: document.querySelector('.tab-btn.active').dataset.tab
        };
      });
      assert.ok(drag.offset<1.6, "Capsule must track the pointer even at full stretch");
      assert.equal(drag.shadow,'none');
      assert.equal(drag.selected,'board');
      await page.mouse.up();
      await page.waitForTimeout(500);
      assert.equal(await active.getAttribute('data-tab'),'messages');
      await buttons.first().tap();
      assert.equal(await active.getAttribute('data-tab'),'board');
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(()=>!window.FAMHolidayDebug.getSnowDiagnostics().snowEnabled);
    assert.equal(await page.locator('.fam-ambient-world').count(),0);
    await page.evaluate(()=>window.FAMHoliday.disable());
    assert.equal(await page.locator('.fam-optical-lens,.winter-festoon,body[data-rim-only]').count(),0);
    assert.equal(await page.locator('.logo-title').innerText(),'Волна');
    assert.deepEqual(errors,[]);
    console.log('Three drags, three taps, unique overlays and reduced motion passed');
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
