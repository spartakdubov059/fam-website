import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {origin,verifyStagingInstance} from './staging-config.mjs';

await verifyStagingInstance();
const run=promisify(execFile);
async function seed(){await run(process.execPath,[new URL('./seed-demo.mjs',import.meta.url).pathname],{env:process.env});}
async function login(account){
  const response=await fetch(origin+'/local-session',{method:'POST',redirect:'manual',
    headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:'account='+account});
  assert.equal(response.status,303);return response.headers.get('set-cookie').split(';')[0];
}
async function get(path,cookie){const response=await fetch(origin+path,{headers:{cookie}});assert.equal(response.status,200);return response.json();}
async function snapshot(){
  const student=await login('student'),second=await login('second'),council=await login('council');
  const [feed,pulse,ideas,messages,favorites,workflow]=await Promise.all([
    get('/api/v1/listings',student),get('/api/v1/pulse',student),get('/api/v1/me/ideas',student),
    get('/api/v1/messages',second),get('/api/v1/favorites',second),get('/api/v1/school/ideas/workflow',council)]);
  return {listings:feed.listings.map(x=>x.id).sort(),announcements:pulse.announcements.map(x=>x.id).sort(),
    polls:pulse.polls.map(x=>x.id).sort(),ideas:ideas.ideas.map(x=>x.id).sort(),
    messages:messages.messages.map(x=>x.id).sort(),favorites,workflow:workflow.ideas.map(x=>x.id).sort()};
}
await seed();const first=await snapshot();
assert.equal(first.listings.length,4);assert.equal(first.announcements.length,2);assert.equal(first.polls.length,3);
assert.equal(first.workflow.length,1);assert.equal(first.ideas.length,1);assert.equal(first.messages.length,1);
await seed();assert.deepEqual(await snapshot(),first);
console.log('LOCAL_DEMO_SEED_PASS: four listings, event, announcement, poll, idea, message and repeat without duplicates');

// Exercise the actual user journeys after seeding, through the same HTTP
// endpoints and role sessions used by the interactive staging site.
async function mutate(path,cookie,method,body,expected){
  const headers={cookie,origin};
  if(body!==undefined)headers['content-type']='application/json';
  const response=await fetch(origin+path,{method,headers,
    body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();
  assert.equal(response.status,expected, path+' '+JSON.stringify(data));
  return data;
}
const student=await login('student'),second=await login('second'),council=await login('council');
for (const listing of (await get('/api/v1/listings',second)).listings) {
  assert.equal(listing.photo_url,'/api/v1/listings/'+listing.id+'/photo','seeded listing must expose its approved photo');
  const photo=await fetch(origin+listing.photo_url,{headers:{cookie:second}});
  assert.equal(photo.status,200);
  assert.match(photo.headers.get('content-type'),/^image\/webp/);
  assert.ok((await photo.arrayBuffer()).byteLength>0);
  assert.equal((await fetch(origin+listing.photo_url)).status,404,'photo must remain private to signed-in school users');
}
console.log('LOCAL_SEEDED_PHOTOS_PASS: approved images readable by school members, anonymous access denied');
const saved=(await get('/api/v1/favorites',second)).favorite_ids;
assert.ok(saved.length);
const lookup=await mutate('/api/v1/favorites/lookup',second,'POST',{listing_ids:saved},200);
assert.deepEqual(lookup.favorite_ids,saved);
assert.deepEqual((await mutate('/api/v1/favorites/lookup',student,'POST',{listing_ids:saved},200)).favorite_ids,[]);
await mutate('/api/v1/favorites/lookup',second,'POST',{listing_ids:['invalid']},400);
const feed=await get('/api/v1/pulse',second);
assert.ok(feed.polls_next_cursor);
const older=await get('/api/v1/pulse/polls?before='+encodeURIComponent(feed.polls_next_cursor),second);
assert.ok(older.polls.length && !older.polls.some(p=>feed.polls.some(first=>first.id===p.id)));
const event=feed.announcements.find(x=>x.title==='Книжный клуб в библиотеке'&&x.kind==='open_event');
assert.ok(event,'approved event must be visible to another student');
const registrationPath='/api/v1/listings/'+event.id+'/registrations';
await mutate(registrationPath,second,'POST',undefined,201);
await mutate(registrationPath,second,'POST',undefined,409);
const registrations=await get('/api/v1/event-registrations',second);
assert.ok(registrations.registrations.some(x=>x.event_id===event.id));
await mutate(registrationPath+'/me',second,'DELETE',undefined,200);
const poll=(await get('/api/v1/pulse',student)).polls.find(x=>x.question==='Какую выставку устроим?');
assert.ok(poll);
const votePath='/api/v1/pulse/polls/'+poll.id+'/votes';
await mutate(votePath,student,'POST',{choice_index:1},201);
await mutate(votePath,student,'POST',{choice_index:0},409);
const idea=(await get('/api/v1/me/ideas',student)).ideas[0];
await mutate('/api/v1/school/ideas/workflow/'+idea.id+'/status',student,'PATCH',{status:'in_progress'},403);
await mutate('/api/v1/school/ideas/workflow/'+idea.id+'/status',council,'PATCH',{status:'in_progress'},200);
const message=(await get('/api/v1/messages',second)).messages[0];
assert.ok(message);
await mutate('/api/v1/messages/'+message.id+'/read',student,'PATCH',undefined,404);
await mutate('/api/v1/messages/'+message.id+'/read',second,'PATCH',undefined,200);
const notificationKey='message:'+message.id;
const secondId=(await get('/api/v1/me',second)).profile.id;
await mutate('/api/v1/notification-reads',second,'POST',{expected_account_id:secondId,notification_keys:[notificationKey]},200);
assert.ok((await get('/api/v1/notification-reads',second)).notification_keys.includes(notificationKey));
assert.ok(!(await get('/api/v1/notification-reads',student)).notification_keys.includes(notificationKey));
console.log('LOCAL_USER_JOURNEYS_PASS: event registration and cancellation, poll voting, council workflow, message privacy and notification state');

const admin=await login('admin');
const profile=await get('/api/v1/me',student);
assert.match(profile.profile.avatar_url,/^\/api\/v1\/avatars\/[0-9a-f-]{36}\/photo$/);
const photo=await fetch(origin+profile.profile.avatar_url,{headers:{cookie:student}});
assert.equal(photo.status,200);
assert.ok((await photo.arrayBuffer()).byteLength>0);
const reviews=await get('/api/v1/avatars/moderation',admin);
const pendingAvatar=reviews.requests.find(item=>item.user_id==='22222222-2222-4222-8222-222222222222');
assert.ok(pendingAvatar,'second synthetic avatar must await review');
const forbidden=await fetch(origin+'/api/v1/avatars/moderation',{headers:{cookie:student}});
assert.equal(forbidden.status,403);
await mutate('/api/v1/avatars/'+pendingAvatar.id+'/moderation',student,'PATCH',{decision:'approve'},403);
await mutate('/api/v1/avatars/'+pendingAvatar.id+'/moderation',admin,'PATCH',{decision:'approve'},200);
assert.match((await get('/api/v1/me',second)).profile.avatar_url,/^\/api\/v1\/avatars\/[0-9a-f-]{36}\/photo$/);
console.log('LOCAL_AVATAR_JOURNEY_PASS: upload, pending review, role restriction, approval and photo read');

const adminProfile=(await get('/api/v1/me',admin)).profile;
const studentProfile=(await get('/api/v1/me',student)).profile;
const staffFields={person_type:'school_staff',class_name:'',staff_position:'Тестовая должность'};
await mutate('/api/v1/me',admin,'PATCH',{...staffFields,expected_revision:adminProfile.profile_revision,first_name:adminProfile.first_name,last_name:adminProfile.last_name},200);
await mutate('/api/v1/me',student,'PATCH',{...staffFields,expected_revision:studentProfile.profile_revision,first_name:studentProfile.first_name,last_name:studentProfile.last_name,
  role:'school_admin',school_id:'other-school'},200);
assert.equal((await get('/api/v1/me',student)).profile.role,'student');
const staffQueue=await get('/api/v1/staff-verifications',admin);
assert.ok(staffQueue.requests.some(x=>x.user_id===studentProfile.id));
assert.ok(!staffQueue.requests.some(x=>x.user_id===adminProfile.id));
await mutate('/api/v1/staff-verifications/'+adminProfile.id,admin,'PATCH',{decision:'approved'},403);
await mutate('/api/v1/staff-verifications/'+studentProfile.id,admin,'PATCH',{decision:'approved'},200);
assert.equal((await get('/api/v1/me',student)).profile.staff_verification_status,'approved');
assert.equal((await get('/api/v1/me',admin)).profile.staff_verification_status,'pending');
console.log('LOCAL_STAFF_REVIEW_PASS: independent review, self-review denial and no role escalation');
