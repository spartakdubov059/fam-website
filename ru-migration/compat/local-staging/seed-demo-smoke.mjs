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
assert.equal(first.listings.length,4);assert.equal(first.announcements.length,2);assert.equal(first.polls.length,1);
assert.equal(first.workflow.length,1);assert.equal(first.ideas.length,1);assert.equal(first.messages.length,1);
await seed();assert.deepEqual(await snapshot(),first);
console.log('LOCAL_DEMO_SEED_PASS: four listings, event, announcement, poll, idea, message and repeat without duplicates');
