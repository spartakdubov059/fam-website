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
test('chat query is scoped before applying the history limit', () => {
  const fn = vm.runInNewContext(section('  function scopeChatQuery', '  async function loadChatMessages') + '; scopeChatQuery');
  const q = {eq:(k,v)=>[k,v],is:(k,v)=>[k,v]};
  assert.deepEqual(fn(q,'listing-1'),['listing_id','listing-1']);
  assert.deepEqual(fn(q,null),['listing_id',null]);
  assert.match(section('  async function loadChatMessages','  const uncertainChatSends'), /scopeChatQuery\(sb\.from\("messages"\)/);
});
test('uncertain chat send preserves draft and requires verification before repeat', async () => {
  const alerts=[], fields={chatInput:{value:'synthetic message'},chatForm:{querySelector:()=>({disabled:false})},
    chatMessages:{textContent:'',appendChild(){},scrollHeight:1}};
  let calls=0;
  const ctx={
    $:id=>fields[id], curChat:{userId:'synthetic-recipient'}, currentTab:'messages',
    isChatSubmitting:false, confirm:()=>false, alert:m=>alerts.push(m),
    makeUniqueFileSuffix:()=> 'synthetic', updateAiStatus(){},
    document:{createElement:()=>({style:{}}),getElementById:()=>null},
    sb:{functions:{invoke:async()=>{calls++;throw Error('offline');}}}
  };
  vm.runInNewContext(section('  const uncertainChatSends','  window.handleEventBtn'),ctx);
  const event={preventDefault(){}};
  await fields.chatForm.onsubmit(event); await fields.chatForm.onsubmit(event);
  assert.equal(calls,1);
  assert.equal(fields.chatInput.value,'synthetic message');
  assert.match(alerts[0],/могло отправиться/);
});
test('image signing can recover after a failed request', async () => {
  let calls=0;
  const base='https://example.invalid';
  const ctx={SUPABASE_URL:base, renderIdeas(){},renderIdeaFolderContent(){},
    sb:{storage:{from:()=>({createSignedUrls:async()=>{
      if (++calls===1) throw Error('offline');
      return {data:[{signedUrl:base+'/storage/v1/object/sign/idea-images/test'}],error:null};
    }})}}};
  const fn=vm.runInNewContext(section('  async function hydrateIdeaImages','  function parseListingImageObjectReference')+'; hydrateIdeaImages',ctx);
  const id='a'.repeat(36), idea={image_paths:[id+'/idea_'+id+'.png']};
  await fn([idea]); assert.equal(idea._ideaImagesHydrated,false);
  await fn([idea]); assert.equal(idea._ideaImagesHydrated,true);
  assert.equal(idea.display_image_urls.length,1);
});
test('registration ignores a second submit while the first is pending', async () => {
  let calls=0, finish;
  const fields={
    authEmail:{value:'synthetic@example.invalid'},authPassword:{value:'synthetic-password'},
    authTitle:{textContent:'Регистрация'},authSchool:{value:'synthetic'},
    authFirstName:{value:'Тест'},authLastName:{value:'Пример'},
    authPersonType:{value:'student'},authClassName:{value:'8А'},authMsg:{textContent:''},authForm:{}
  };
  const ctx={$:id=>fields[id], FAM_CLASSES:['8А'], famSignupRedirectUrl:()=>undefined,
    sb:{auth:{signUp:()=>{calls++;return new Promise(r=>{finish=r;});}}},
    closeModal(){},alert(){},reportFamSiteError(){},location:{reload(){}}};
  vm.runInNewContext(section('  let authSubmitting','  function positionIndicator'),ctx);
  const event={preventDefault(){},currentTarget:{querySelector:()=>({disabled:false})}};
  const first=fields.authForm.onsubmit(event);
  await fields.authForm.onsubmit(event);
  assert.equal(calls,1);
  finish({data:{session:null},error:null});
  await first;
});
