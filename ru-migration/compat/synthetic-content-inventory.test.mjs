import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {SYNTHETIC_CATALOG_STEP_NAMES} from './synthetic-linked-rehearsal.mjs';
import {checkSyntheticContentInventory} from './synthetic-content-inventory.mjs';

const id=n=>`${String(n).padStart(8,'0')}-1111-4111-8111-111111111111`;
function fixture(){
  const plans=SYNTHETIC_CATALOG_STEP_NAMES.map(()=>({}));
  const set=(name,plan)=>{plans[SYNTHETIC_CATALOG_STEP_NAMES.indexOf(name)]=plan;};
  set('listings',{listings:[{id:id(1)}],listing_media:[]});
  set('legacy_events',{rows:[{id:id(2)}],review_plan:{ok:true,code:'LEGACY_EVENT_REVIEW_MAPPING_READY',
    events:[],inventory_sha256:createHash('sha256').update('[]').digest('hex'),live_import_authorized:false}});
  set('favorites',{rows:[{user_id:id(3),listing_id:id(1)}]});
  set('messages',{rows:[{id:id(4)}]});
  set('notification_reads',{rows:[{user_id:id(3),notification_key:'synthetic:notice'}]});
  set('school_pulse',{announcements:[],polls:[],votes:[]});set('feedback',{rows:[]});
  set('school_role_requests',{requests:[],history:[]});
  set('event_registrations',{rows:[],occupancy:{rows:[]}});
  set('ideas',{content:{ideas:[]},media:{idea_images:[],pending_media:[]}});
  set('suspensions',{rows:[],open:[],audit_events:[]});set('safety_incidents',{rows:[]});
  set('school_admin_audit',{rows:[]});set('account_deletion_requests',{rows:[],open:[]});
  set('school_catalog',{rows:[]});set('agent_ideas',{rows:[]});
  set('school_agent_reports',{reports:[]});set('agent_daily_reports',{reports:[]});
  set('agent_event_archive',{rows:[]});set('legacy_profiles',{stage_snapshots:[]});set('submission_quotas',{rows:[]});
  set('profile_avatars',{rows:[]});set('avatar_review_queue',{rows:[]});
  const tables={fam_listings:[],fam_favorites:[],fam_messages:[],fam_notification_reads:[],
    fam_school_announcements:[],fam_school_polls:[],fam_school_poll_votes:[],fam_feedbacks:[],
    fam_school_role_requests:[],fam_school_role_request_audit:[],fam_event_registrations:[],fam_event_occupancy:[],
    fam_ideas:[],fam_idea_images:[],fam_account_suspensions:[],fam_account_suspension_open:[],
    fam_account_suspension_audit:[],fam_safety_incidents:[],fam_school_admin_audit:[],
    fam_account_deletion_requests:[],fam_account_deletion_open:[],
    fam_schools:[],fam_school_bootstrap_seals:[],fam_agent_ideas:[],fam_agent_school_daily_reports:[],
    fam_agent_daily_reports:[],fam_legacy_agent_event_archive:[],fam_legacy_migration_profiles:[],fam_submission_quotas:[],
    fam_avatar_reviews:[],fam_pending_media:[],fam_account_recovery_requests:[]};
  const sql=async parts=>[tables[/FROM (\w+)/.exec(parts.join(''))[1]]];
  return {plans,tables,sql};
}
test('partial recovery accepts only expected keys and requires complete inventory at the end',async()=>{
  const {plans,tables,sql}=fixture();
  assert.equal((await checkSyntheticContentInventory(sql,plans)).ok,true);
  assert.equal((await checkSyntheticContentInventory(sql,plans,{complete:true})).code,'SYNTHETIC_CONTENT_INVENTORY_INCOMPLETE');
  tables.fam_listings=[{id:id(1)},{id:id(2)}];tables.fam_favorites=[{user_id:id(3),listing_id:id(1)}];
  tables.fam_messages=[{id:id(4)}];tables.fam_notification_reads=[{user_id:id(3),notification_key:'synthetic:notice'}];
  assert.equal((await checkSyntheticContentInventory(sql,plans,{complete:true})).ok,true);
  tables.fam_messages.push({id:id(5)});
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
  tables.fam_messages=[{id:id(4)},{id:id(4)}];
  assert.equal((await checkSyntheticContentInventory(sql,plans)).ok,false);
  tables.fam_messages=[{id:id(4)}];tables.fam_school_polls=[{poll_id:id(6)}];
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
  tables.fam_school_polls=[];tables.fam_school_role_requests=[{issuer:'https://login.yandex.ru',subject:'123'}];
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
});
test('composite and historical keys are checked without adopting unrelated rows',async()=>{
  const {plans,tables,sql}=fixture();
  const plan=name=>plans[SYNTHETIC_CATALOG_STEP_NAMES.indexOf(name)];
  plan('ideas').media.idea_images=[{idea_id:id(7),image_index:0}];
  plan('suspensions').audit_events=[{event_id:`legacy:${id(8)}:issued`}];
  tables.fam_idea_images=[{idea_id:id(7),image_index:0}];
  tables.fam_account_suspension_audit=[{suspension_event_id:`legacy:${id(8)}:issued`}];
  assert.equal((await checkSyntheticContentInventory(sql,plans)).ok,true);
  tables.fam_idea_images.push({idea_id:id(7),image_index:1});
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
});
test('invalid plans and database failures fail closed',async()=>{
  const {plans,sql}=fixture();
  plans[0].listings.push({id:id(1)});
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'INVALID_SYNTHETIC_CONTENT_SCOPE');
  const valid=fixture();
  assert.equal((await checkSyntheticContentInventory(async()=>{throw Error('offline');},valid.plans)).code,'SYNTHETIC_CONTENT_INVENTORY_READ_FAILED');
  assert.equal((await checkSyntheticContentInventory(sql,valid.plans.slice(1))).ok,false);
});
test('service inventories retain school seals and exact microsecond quota windows',async()=>{
  const {plans,tables,sql}=fixture();
  const plan=name=>plans[SYNTHETIC_CATALOG_STEP_NAMES.indexOf(name)];
  plan('school_catalog').rows=[{id:'school:synthetic'}];
  plan('submission_quotas').rows=[{user_id:id(3),action:'listing',window_start:'2026-12-01T14:30:00.123456+03:00'}];
  tables.fam_schools=[{school_id:'school:synthetic'}];
  tables.fam_school_bootstrap_seals=[{school_id:'school:synthetic'}];
  tables.fam_submission_quotas=[{user_id:id(3),action:'listing',
    window_us:String(BigInt(Date.parse('2026-12-01T11:30:00.123Z'))*1000n+456n)}];
  assert.equal((await checkSyntheticContentInventory(sql,plans)).ok,true);
  tables.fam_submission_quotas[0].window_us=String(BigInt(tables.fam_submission_quotas[0].window_us)+1n);
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
  tables.fam_submission_quotas=[];tables.fam_school_bootstrap_seals.push({school_id:'foreign'});
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
});
test('foreign media and avatar reviews cannot be adopted during recovery',async()=>{
  const {plans,tables,sql}=fixture();
  const plan=name=>plans[SYNTHETIC_CATALOG_STEP_NAMES.indexOf(name)];
  plan('profile_avatars').rows=[{review_id:id(9),image_key:'pending/synthetic/avatar.webp'}];
  plan('ideas').media.pending_media=[{object_key:'pending/synthetic/idea.webp'}];
  tables.fam_avatar_reviews=[{id:id(9)}];
  tables.fam_pending_media=[{object_key:'pending/synthetic/avatar.webp'},{object_key:'pending/synthetic/idea.webp'}];
  assert.equal((await checkSyntheticContentInventory(sql,plans)).ok,true);
  tables.fam_pending_media.push({object_key:'pending/synthetic/foreign.webp'});
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
  tables.fam_pending_media.pop();tables.fam_avatar_reviews.push({id:id(10)});
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
});
test('validated listings without media can be recovered but incomplete media plans cannot',async()=>{
  const {plans,sql}=fixture();
  plans[0].code='LISTING_MAPPING_READY';
  delete plans[0].listing_media;
  assert.equal((await checkSyntheticContentInventory(sql,plans)).ok,true);
  plans[0].code='LISTING_MEDIA_MAPPING_READY';
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'INVALID_SYNTHETIC_CONTENT_SCOPE');
});

test('manual recovery tickets are never adopted into a synthetic migration',async()=>{
  const {plans,tables,sql}=fixture();
  tables.fam_account_recovery_requests.push({requester_key:'foreign'});
  assert.equal((await checkSyntheticContentInventory(sql,plans)).code,'SYNTHETIC_CONTENT_INVENTORY_CONFLICT');
});
