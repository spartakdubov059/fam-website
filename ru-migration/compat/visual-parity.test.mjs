import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {compareInterfaceInventory,comparePageResources,comparePinnedInterfaceStyle,interfacePageResources,interfaceSourceEntries} from './audit-interface-source.mjs';

const rootHtml=readFileSync(new URL('../../index.html',import.meta.url),'utf8');
const ruStyle=readFileSync(new URL('../app/web/shell.css',import.meta.url),'utf8');
const styleManifest=JSON.parse(readFileSync(new URL('./volna-style-source-manifest.json',import.meta.url),'utf8'));
// Independent snapshot of the pinned source index.html, verified against the manifest.
const rootStyle=readFileSync(new URL('../source-reference/volna-inline-style.css',import.meta.url),'utf8').trim();

test('inline style audit detects source changes and stale RU styles independently',()=>{
  const style='body { color: red; }';
  const manifest={index_blob:'a'.repeat(40),style_sha256:createHash('sha256').update(style).digest('hex')};
  const input={html:`<style>\n${style}\n</style>`,indexBlob:manifest.index_blob,
    ruCss:`/* BEGIN PINNED SOURCE STYLE */\n${style}\n/* END PINNED SOURCE STYLE */`,manifest};
  assert.deepEqual(comparePinnedInterfaceStyle(input),[]);
  assert.deepEqual(comparePinnedInterfaceStyle({...input,indexBlob:'b'.repeat(40),html:'<style>body { color: blue; }</style>'})
    .map(x=>x.reason),['index_source_changed','inline_style_source_changed']);
  assert.deepEqual(comparePinnedInterfaceStyle({...input,ruCss:'body {}'}).map(x=>x.reason),['inline_style_target_changed']);
  assert.deepEqual(comparePinnedInterfaceStyle({...input,html:input.html+input.html}).map(x=>x.reason),['inline_style_source_changed']);
});

test('new local page resources require an explicit RU mapping or exclusion',()=>{
  assert.deepEqual(comparePageResources(rootHtml,interfaceSourceEntries()),[]);
  const example='<script src="./new.js?v=2"></script><link rel="stylesheet" href="/new.css">'
    +'<script>const example = \'<link rel="stylesheet" href="fake.css">\';</script>'
    +'<script src="https://example.test/remote.js"></script>';
  assert.deepEqual(interfacePageResources(example),['new.css','new.js']);
  assert.deepEqual(comparePageResources(example,[{source:'new.js'}]),
    [{source:'new.css',reason:'page_resource_unclassified'}]);
  const excluded={source:'legacy.js',git_blob:'1'.repeat(40),mode:'excluded'};
  assert.equal(compareInterfaceInventory([excluded],new Map([['legacy.js',excluded.git_blob]]),()=>null)
    .findings[0].reason,'exclusion_unjustified');
});

test('interface source audit checks copied assets and reports changed or missing source',()=>{
  const entries=interfaceSourceEntries();
  const pinned=new Map(entries.map(item=>[item.source,item.git_blob]));
  const readTarget=path=>readFileSync(new URL('../app/web/'+path,import.meta.url));
  assert.deepEqual(compareInterfaceInventory(entries,pinned,readTarget).findings,[]);
  const sample=entries.find(item=>item.mode==='copy');
  const changed=new Map(pinned);
  changed.set(sample.source,'0'.repeat(40));
  const findings=compareInterfaceInventory([sample],changed,()=>Buffer.from('changed')).findings;
  assert.deepEqual(findings.map(item=>item.reason),['source_changed','copy_changed']);
  assert.deepEqual(compareInterfaceInventory([sample],new Map(),()=>{throw Error('missing');})
    .findings.map(item=>item.reason),['source_missing','target_missing']);
});
test('RU source stylesheet matches the pinned current main revision',()=>{
  assert.match(styleManifest.revision,/^[0-9a-f]{40}$/);
  assert.match(styleManifest.index_blob,/^[0-9a-f]{40}$/);
  assert.ok(rootStyle);
  assert.equal(createHash('sha256').update(rootStyle).digest('hex'),styleManifest.style_sha256);
  const pulseCss=readFileSync(new URL('../app/web/source-pulse.css',import.meta.url));
  assert.equal(createHash('sha256').update(pulseCss).digest('hex'),styleManifest.pulse_css_sha256);
  assert.match(styleManifest.pulse_css_blob,/^[0-9a-f]{40}$/);
  for(const name of ['famBannerDrift','famBannerLightSweep'])assert.ok(rootStyle.includes('@keyframes '+name));
});

const ruShell=readFileSync(new URL('../app/web/shell-bootstrap.js',import.meta.url),'utf8');

function normalizedRule(css,selector){
  let start=-1,open=-1,searchFrom=0;
  while((start=css.indexOf(selector,searchFrom))!==-1){
    const previousBoundary=Math.max(css.lastIndexOf('}',start-1),css.lastIndexOf('{',start-1));
    const prefix=css.slice(previousBoundary+1,start).replace(/\/\*[\s\S]*?\*\//g,'').trim();
    const candidateOpen=css.indexOf('{',start+selector.length);
    if(candidateOpen!==-1){
      const suffix=css.slice(start+selector.length,candidateOpen).replace(/\/\*[\s\S]*?\*\//g,'').trim();
      if(prefix===''&&suffix===''){open=candidateOpen;break;}
    }
    searchFrom=start+selector.length;
  }
  assert.notEqual(start,-1,`missing exact design rule ${selector}`);
  assert.notEqual(open,-1,`missing declaration block for ${selector}`);
  let depth=0;
  for(let index=open;index<css.length;index++){
    if(css[index]==='{')depth++;
    else if(css[index]==='}'&&--depth===0)
      return css.slice(start,index+1).replace(/\s+/g,' ').trim();
  }
  assert.fail(`unclosed design rule ${selector}`);
}

function normalizedAtRule(css,atRule){
  const start=css.indexOf(atRule);
  assert.notEqual(start,-1,`missing responsive rule ${atRule}`);
  const open=css.indexOf('{',start+atRule.length);
  assert.notEqual(open,-1,`missing block for responsive rule ${atRule}`);
  let depth=0;
  for(let index=open;index<css.length;index++){
    if(css[index]==='{')depth++;
    else if(css[index]==='}'&&--depth===0)
      return css.slice(start,index+1).replace(/\s+/g,' ').trim();
  }
  assert.fail(`unclosed responsive rule ${atRule}`);
}

function normalizedTopLevelRules(css){
  const rules=new Map();
  let ruleStart=0;
  for(let index=0;index<css.length;index++){
    if(css[index]!=='{')continue;
    const selector=css.slice(ruleStart,index).replace(/\/\*[\s\S]*?\*\//g,'').trim();
    let depth=1,end=index+1;
    for(;end<css.length&&depth>0;end++){
      if(css[end]==='{')depth++;
      else if(css[end]==='}')depth--;
    }
    if(!selector.startsWith('@')&&selector&&!rules.has(selector)){
      rules.set(selector,css.slice(ruleStart,end).replace(/\/\*[\s\S]*?\*\//g,'').replace(/\s+/g,' ').trim());
    }
    index=end-1;
    ruleStart=end;
  }
  return rules;
}

test('visual parity matcher selects complete CSS selectors, not substrings',()=>{
  const css='.body-copy { color: red; } body { margin: 0; } .hero-script { font-size: 4px; } .hero { display: flex; }';
  assert.equal(normalizedRule(css,'body'),'body { margin: 0; }');
  assert.equal(normalizedRule(css,'.hero'),'.hero { display: flex; }');
});

test('FAM RU keeps the original site design rules for shared visual components',()=>{
  assert.ok(rootStyle,'original FAM inline design stylesheet is present');
  const sharedRules=[
    ':root','body','.bg-decor','.header','.header-inner','.logo','.logo-mark','.logo-title',
    '.logo-slogan','.header-actions','.icon-round','.button','.button-primary','.button-secondary',
    'main','.hero-wrap','.hero','.hero-slide','.hero-slide.hero-img','.hero-slide.hero-img img',
    '.hero-slide.hero-brand','.hero-crown','.hero-script','.hero-script span','.hero-sub','.hero-cta',
    '.hero-cta svg','.hero-spark','.hero-graffiti','.ai-live','.ai-live i','.hero-event',
    '.hero-dots','.hero-dot','.hero-dot.active','.search-pill','.cat-tiles','.cat-tile',
    '.foryou-row','.l-grid','.l-card','.l-imgwrap','.l-title','.l-price','.tabbar',
    '.tab-btn','.tab-ico','.tab-label','.tabbar-indicator','.modal','.modal.open','.modal-content',
    '.footer','.footer-brand',
  ];
  for(const selector of sharedRules){
    assert.equal(normalizedRule(ruStyle,selector),normalizedRule(rootStyle,selector),
      `FAM RU visual rule differs from original: ${selector}`);
  }
  const originalAnimations=[...rootStyle.matchAll(/@keyframes\s+([\w-]+)/g)].map(match=>match[1]);
  for(const name of originalAnimations){
    const selector=`@keyframes ${name}`;
    assert.equal(normalizedRule(ruStyle,selector),normalizedRule(rootStyle,selector),
      `FAM RU animation differs from original: ${name}`);
  }
});

test('FAM RU preserves every top-level selector and rule from the original stylesheet',()=>{
  assert.ok(rootStyle,'original FAM inline design stylesheet is present');
  const original=normalizedTopLevelRules(rootStyle);
  const russian=normalizedTopLevelRules(ruStyle);
  for(const [selector,rule] of original){
    assert.equal(russian.get(selector),rule,`FAM RU visual rule differs from original: ${selector}`);
  }
});

test('RU hero retains the action slide and the pinned Волна banner collection',()=>{
  assert.match(rootHtml,/class="hero-slide hero-brand"[\s\S]*?class="hero-crown"[\s\S]*?class="hero-script"/,
    'original FAM hero source includes the branded slide');
  assert.match(ruShell,/class="hero-slide hero-brand"[\s\S]*?class="hero-crown"[\s\S]*?class="hero-script"/,
    'FAM RU keeps the original branded slide structure');
  const manifest=JSON.parse(readFileSync(new URL('./volna-banner-source-manifest.json',import.meta.url),'utf8'));
  assert.match(manifest.revision,/^[0-9a-f]{40}$/);
  const bannerNames=[...ruShell.matchAll(/src="\/assets\/(volna-banner-\d+\.jpg)"/g)].map(match=>match[1]);
  assert.deepEqual(bannerNames,Object.keys(manifest.git_blobs),'RU uses the pinned collection in source order');
  for(const name of bannerNames){
    const bytes=readFileSync(new URL(`../app/web/assets/${name}`,import.meta.url));
    const hash=createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    assert.equal(hash,manifest.git_blobs[name],`source blob mismatch: ${name}`);
  }
});

test('FAM RU keeps the original phone and reduced-motion rules',()=>{
  assert.ok(rootStyle,'original FAM inline design stylesheet is present');
  for(const atRule of [
    '@media (max-width: 520px)',
    '@media (max-width: 767px)',
    '@media (prefers-reduced-motion: reduce)',
  ]){
    assert.equal(normalizedAtRule(ruStyle,atRule),normalizedAtRule(rootStyle,atRule),
      `FAM RU responsive design rule differs from original: ${atRule}`);
  }
});

test('FAM RU serves the exact six original banner image files',()=>{
  for(let index=1;index<=6;index++){
    const name=`banner-${index}.webp`;
    const original=readFileSync(new URL(`../../${name}`,import.meta.url));
    const russian=readFileSync(new URL(`../app/web/assets/${name}`,import.meta.url));
    assert.equal(createHash('sha256').update(russian).digest('hex'),
      createHash('sha256').update(original).digest('hex'),`${name} differs from original FAM`);
  }
});

test('PWA and installation use the pinned current source icons',()=>{
  const pinned=JSON.parse(readFileSync(new URL('./volna-pwa-source-manifest.json',import.meta.url),'utf8'));
  const manifest=JSON.parse(readFileSync(new URL('../app/web/manifest.webmanifest',import.meta.url),'utf8'));
  assert.match(pinned.revision,/^[0-9a-f]{40}$/);
  assert.equal(manifest.icons.length,Object.keys(pinned.files).length);
  for(const [name,source] of Object.entries(pinned.files)){
    const bytes=readFileSync(new URL(`../app/web/assets/${name}`,import.meta.url));
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16),source.size);
    assert.equal(bytes.readUInt32BE(20),source.size);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),source.sha256);
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),source.git_blob);
    assert.ok(manifest.icons.some(icon=>icon.src===`/assets/${name}`&&icon.sizes===`${source.size}x${source.size}`));
  }
  assert.match(readFileSync(new URL('../app/web/index.html',import.meta.url),'utf8'),
    /rel="apple-touch-icon" href="\/assets\/volna-pwa-192\.png"/);
  assert.equal((ruShell.match(/src="\/assets\/volna-pwa-192\.png"/g)??[]).length,2,
    'both installation dialog illustrations use the current icon');
});
