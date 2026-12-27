import { origin, verifyStagingInstance } from './staging-config.mjs';
await verifyStagingInstance();
// Populate only the loopback synthetic staging site with fictional examples.
import sharp from 'sharp';
import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { ydbPort } from './staging-config.mjs';
async function request(path,{cookie,method='GET',body,type}={}){
  const headers={};if(cookie)headers.cookie=cookie;
  if(method!=='GET')headers.origin=origin;
  if(body!==undefined)headers['content-type']=type??'application/json';
  const response=await fetch(origin+path,{method,headers,body:body===undefined?undefined:type?body:JSON.stringify(body),redirect:'manual'});
  const text=await response.text();let data;try{data=JSON.parse(text);}catch{data=text;}
  return {status:response.status,headers:response.headers,data};
}
async function login(account){
  const r=await request('/local-session',{method:'POST',type:'application/x-www-form-urlencoded',body:'account='+account});
  assert.equal(r.status,303);return r.headers.get('set-cookie').split(';')[0];
}
const student=await login('student'),admin=await login('admin');
const feed=await request('/api/v1/listings',{cookie:student});assert.equal(feed.status,200);
const examples=[
  ['Сборник задач по математике','Учёба','Сборник с решениями для восьмого класса.','#4c63ae','book'],
  ['Набор цветных карандашей','Творчество','Набор для рисования, почти не использовался.','#a74e75','pencils'],
  ['Настольная лампа','Вещи','Лампа с регулируемой ножкой для рабочего стола.','#26817b','lamp'],
  ['Помощь с английским','Услуги','Могу помочь подготовиться к школьной контрольной.','#9a6439','book'],
];
function artwork(color,kind){
  const shape=kind==='book'
    ?'<rect x="198" y="95" width="230" height="250" rx="14" fill="#162745"/><rect x="180" y="80" width="230" height="250" rx="14" fill="#f3d9a1"/><path d="M206 82v244" stroke="#c68e4c" stroke-width="8"/><path d="M235 145h135m-135 24h100" stroke="#875d38" stroke-width="9" stroke-linecap="round"/>'
    :kind==='pencils'
    ?['#ffd575','#91dfd0','#fb899e','#a6a0fa'].map((c,i)=>`<g transform="translate(${195+i*50} 82) rotate(-8)"><rect width="29" height="220" rx="5" fill="${c}"/><path d="M0 220l14 37 15-37" fill="#eac08d"/><path d="M9 244l5 13 5-13" fill="#303345"/></g>`).join('')
    :'<ellipse cx="310" cy="324" rx="105" ry="20" fill="#122b39"/><path d="M310 310V190l-66-61" fill="none" stroke="#ded5bb" stroke-width="17" stroke-linecap="round"/><path d="M185 128q45-75 115 0z" fill="#f7cf79"/>';
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${color}"/><stop offset="1" stop-color="#172033"/></linearGradient></defs><rect width="640" height="400" fill="url(#g)"/><circle cx="480" cy="90" r="95" fill="#fff" opacity=".08"/>${shape}</svg>`);
}
for(const [title,category,description,color,kind] of examples){
  if(feed.data.listings.some(x=>x.title===title))continue;
  const image=await sharp(artwork(color,kind)).png().toBuffer();
  const upload=await request('/api/v1/media/pending',{cookie:student,method:'POST',type:'image/png',body:image});
  assert.equal(upload.status,201,JSON.stringify(upload.data));
  assert.equal(typeof upload.data.image?.key,'string','upload must return a private image key');
  const created=await request('/api/v1/listings',{cookie:student,method:'POST',body:{title,category,description,price_text:'Бесплатно',image_key:upload.data.image.key}});
  assert.equal(created.status,201,JSON.stringify(created.data));
  const photoReview=await request('/api/v1/listings/'+created.data.id+'/photo',{cookie:admin,method:'PATCH',body:{decision:'approve'}});
  assert.equal(photoReview.status,200,JSON.stringify(photoReview.data));
  const reviewed=await request('/api/v1/listings/'+created.data.id+'/moderation',{cookie:admin,method:'PATCH',body:{decision:'approve'}});
  assert.equal(reviewed.status,200,JSON.stringify(reviewed.data));
}
// Populate the other interactive screens through the same authenticated APIs.
// Check each resource before creating it so a second run is safe.
async function get(path,cookie){const r=await request(path,{cookie});assert.equal(r.status,200,JSON.stringify(r.data));return r.data;}
async function post(path,cookie,body){const r=await request(path,{cookie,method:'POST',body});assert.equal(r.status,201,JSON.stringify(r.data));return r.data;}
const second=await login('second');
const pulse=await get('/api/v1/pulse',student);
if(!pulse.announcements.some(x=>x.title==='Неделя чтения'))
  await post('/api/v1/pulse/announcements',admin,{title:'Неделя чтения',body:'В библиотеке открылась выставка книг.',kind:'news'});
if(!pulse.polls.some(x=>x.question==='Какую выставку устроим?'))
  await post('/api/v1/pulse/polls',admin,{question:'Какую выставку устроим?',options:['Книги','Рисунки','Фотографии']});
// Historical examples are inserted only into the verified disposable demo database.
// Stable IDs make repeated seeding safe and keep the normal publishing quota intact.
const demoDriver=new Driver(`grpc://127.0.0.1:${ydbPort}/local`,{'ydb.sdk.enable_discovery':false});
try {
  await demoDriver.ready();
  const client=query(demoDriver);
  const sql=(strings,...values)=>{const statement=client(strings,...values);statement.on('error',()=>{});return statement;};
  const examples=[
    ['a0000000-0000-4000-8000-000000000001','Какой клуб открыть после уроков?'],
    ['a0000000-0000-4000-8000-000000000002','Что обсудим в книжном клубе?'],
    ['a0000000-0000-4000-8000-000000000003','Как провести школьную неделю?'],
    ['a0000000-0000-4000-8000-000000000004','Какую игру выбрать для встречи?'],
  ];
  for(const [id,question] of examples){
    const rows=(await sql`SELECT school_id FROM fam_school_polls WHERE poll_id = ${id};`)[0];
    if(rows.length){assert.equal(rows[0].school_id,'synthetic-staging-school');continue;}
    await sql`INSERT INTO fam_school_polls (poll_id, school_id, author_id, question, options_json, closes_at, created_at)
      VALUES (${id}, 'synthetic-staging-school', '33333333-3333-4333-8333-333333333333', ${question},
        '["Первый вариант","Второй вариант"]', Unwrap(CurrentUtcTimestamp() + Interval('P7D')),
        Unwrap(CAST('2026-01-01T00:00:00Z' AS Timestamp))); `;
  }
} finally { await demoDriver.close(); }
const ownIdeas=await get('/api/v1/me/ideas',student);
let demoIdea=ownIdeas.ideas.find(x=>x.text==='Поставить полку для обмена книгами');
if(!demoIdea) demoIdea=await post('/api/v1/ideas',student,{text:'Поставить полку для обмена книгами',image_keys:[]});
const reviewIdeas=await get('/api/v1/school/ideas',admin);
if(reviewIdeas.ideas.some(x=>x.id===demoIdea.id && x.ai_status==='pending')){
  const review=await request('/api/v1/school/ideas/'+demoIdea.id+'/moderation',{cookie:admin,method:'PATCH',body:{decision:'approve'}});
  assert.equal(review.status,200,JSON.stringify(review.data));
}
const council=await login('council');
const workflow=await get('/api/v1/school/ideas/workflow',council);
assert.ok(workflow.ideas.some(x=>x.id===demoIdea.id));
const messages=await get('/api/v1/messages',student);
const pending=await get('/api/v1/messages/moderation',admin);
const messageText='Привет! Встретимся в библиотеке?';
if(!messages.messages.some(x=>x.body===messageText)&&!pending.messages.some(x=>x.body===messageText)){
  const message=await post('/api/v1/messages',student,{receiver_id:'22222222-2222-4222-8222-222222222222',body:messageText});
  if(message.status==='pending'){
    const review=await request('/api/v1/messages/moderation/'+message.id,{cookie:admin,method:'PATCH',body:{decision:'approve'}});
    assert.equal(review.status,200,JSON.stringify(review.data));
  }
}
if(!pulse.announcements.some(x=>x.kind==='open_event'&&x.title==='Книжный клуб в библиотеке')){
  const event=await post('/api/v1/listings',admin,{title:'Книжный клуб в библиотеке',description:'Обсудим любимые книги.',category:'Мероприятия',event_type:'open',max_seats:0,event_date:'2099-12-01',event_time:'15:00'});
  const review=await request('/api/v1/listings/'+event.id+'/moderation',{cookie:admin,method:'PATCH',body:{decision:'approve'}});
  assert.equal(review.status,200,JSON.stringify(review.data));
}
const secondFeed=await get('/api/v1/listings',second);
const book=secondFeed.listings.find(x=>x.title===examples[0][0]);
if(book){
  const favorite=await request('/api/v1/listings/'+book.id+'/favorite',{cookie:second,method:'PUT'});
  assert.equal(favorite.status,200,JSON.stringify(favorite.data));
}
// Include a reviewed avatar and a second one awaiting school review.
const avatarIds={student:'11111111-1111-4111-8111-111111111111',second:'22222222-2222-4222-8222-222222222222'};
const avatarArt=await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256">
  <rect width="256" height="256" fill="#397c91"/><circle cx="128" cy="92" r="44" fill="#f3d9a1"/>
  <path d="M37 241q5-91 91-91t91 91" fill="#162745"/></svg>`)).png().toBuffer();
for(const [name,cookie] of [['student',student],['second',second]]){
  const me=await get('/api/v1/me',cookie);
  let reviews=(await get('/api/v1/avatars/moderation',admin)).requests;
  let review=reviews.find(item=>item.user_id===avatarIds[name]);
  if(!me.profile.avatar_url&&!review){
    const uploaded=await request('/api/v1/avatars/media/pending',{cookie,method:'POST',type:'image/png',body:avatarArt});
    assert.equal(uploaded.status,201,JSON.stringify(uploaded.data));
    const submitted=await request('/api/v1/me/avatar',{cookie,method:'POST',body:{image_key:uploaded.data.image.key}});
    assert.equal(submitted.status,202,JSON.stringify(submitted.data));
    reviews=(await get('/api/v1/avatars/moderation',admin)).requests;
    review=reviews.find(item=>item.id===submitted.data.request_id);
    assert.ok(review);
  }
  if(name==='student'&&review){
    const approved=await request('/api/v1/avatars/'+review.id+'/moderation',{cookie:admin,method:'PATCH',body:{decision:'approve'}});
    assert.equal(approved.status,200,JSON.stringify(approved.data));
  }
}
console.log('SYNTHETIC_DEMO_SEEDED');
