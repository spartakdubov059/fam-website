const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const html = fs.readFileSync('index.html', 'utf8');
const toml = fs.readFileSync('netlify.toml', 'utf8');
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, 'source section exists');
  return html.slice(a, b);
}
test('inline application parses and CSP hashes match both policies', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(m => !m[1].includes('src='));
  assert.equal(scripts.length, 1);
  new vm.Script(scripts[0][2]);
  const hash = 'sha256-' + crypto.createHash('sha256').update(scripts[0][2]).digest('base64');
  assert.ok(html.slice(0, html.indexOf('</head>')).includes(hash));
  assert.ok(toml.includes(hash));
});
test('independent board requests survive rejected promises', async () => {
  const fn = vm.runInNewContext(section('  async function settleBoardRequests', '  let boardLoadGeneration') + '; settleBoardRequests');
  const results = await fn([Promise.resolve({data: [1]}), Promise.reject(Error('offline')), {data: [3]}]);
  assert.equal(results[0].data[0], 1);
  assert.equal(results[1].error, true);
  assert.equal(results[2].data[0], 3);
});
test('registration network errors explain uncertain outcome without raw errors', () => {
  const fn = vm.runInNewContext(section('  function authFailureText', '  $("authForm").onsubmit') + '; authFailureText');
  assert.match(fn({name:'AuthRetryableFetchError',message:'private detail'}, true), /могла завершиться/);
  assert.match(fn({code:'user_already_exists'}, true), /Попробуйте войти/);
  assert.doesNotMatch(fn({message:'private detail'}, false), /private detail/);
});
function listingHarness(invoke) {
  const removed = [], alerts = [], elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      value: id === 'lCat' ? 'Вещи' : '', files: [], textContent: '', innerHTML: '',
      appendChild() {}, classList: {add(){},remove(){}}, reset(){}
    });
    return elements.get(id);
  }
  element('lImage').files = [{type:'image/png'}];
  const storage = {
    async upload() {return {error:null};},
    async createSignedUrl() {return {data:{signedUrl:'synthetic'},error:null};},
    async remove(paths) {removed.push(...paths);return {error:null};}
  };
  const ctx = {
    $:element, user:{id:'synthetic'}, profile:{}, isListingSubmitting:false,
    sb:{storage:{from:()=>storage},functions:{invoke}},
    prepareImageForUpload:async f=>f, getImageExtension:()=> 'png',
    makeUniqueFileSuffix:()=> 'test', document:{querySelector:()=>null,createElement:()=>({})},
    FAMPrice:{formatListingPrice:()=>''}, functionErrorText:async()=> 'rejected',
    alert:m=>alerts.push(m), confirm:()=>false, updateAiStatus(){}, closeModal(){}, renderListings(){},
    listings:[], notice(){}, console
  };
  vm.runInNewContext(section('  let listingOutcomeUnknown', '  $("fabBtn").onclick'),ctx);
  const event={preventDefault(){},target:{querySelector:()=>({disabled:false,textContent:''})}};
  return {submit:()=>element('listingForm').onsubmit(event),removed,alerts};
}
test('unknown submission retains staged photo and blocks repeat', async () => {
  let calls=0;
  const h=listingHarness(async()=>{calls++; throw Error('connection lost');});
  await h.submit(); await h.submit();
  assert.equal(calls,1); assert.equal(h.removed.length,0);
  assert.match(h.alerts[0],/могло сохраниться/);
});
test('explicit rejection cleans staged photo', async () => {
  const h=listingHarness(async()=>({data:{ok:false,reason:'Проверка отклонена'},error:null}));
  await h.submit();
  assert.equal(h.removed.length,1);
});
