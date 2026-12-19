import test from 'node:test';
import assert from 'node:assert/strict';
import {legacyEventRowDigest,mapLegacyEvents,toLegacyEventListingImportPlan} from './legacy-event-migration.mjs';
import {prepareLinkedLegacyEvents,createLinkedLegacyEventImporter} from './linked-legacy-events.mjs';

const id='11111111-1111-4111-8111-111111111111',school='22222222-2222-4222-8222-222222222222';
const owner='33333333-3333-4333-8333-333333333333',reviewer='44444444-4444-4444-8444-444444444444';
function fixture(target=owner){
  const event={id,school_id:school,organizer_id:owner,title:'Событие',description:'Описание',
    image_url:null,city:null,participants_needed:5,status:'pending',event_date:null,created_at:'2026-11-29T13:14:15.123456Z'};
  const decision={source_digest:legacyEventRowDigest(event),target_school_id:'school',target_user_id:target,
    event_type:'limited',max_seats:5,participants_needed_resolution:'confirmed_max_seats',
    source_status_resolution:'pending_candidate_import_hidden',target_price_text:'',target_status:'hidden',
    event_date:null,event_time:null,image_disposition:'no_image_confirmed',duplicate_listing_id:null,reviewed_by:reviewer};
  const review_plan=mapLegacyEvents([event],[decision],{existingListingIds:new Set()});
  const listing=toLegacyEventListingImportPlan(review_plan);
  return {code:'LEGACY_EVENTS_LINKED_PLAN',source_digest:'a'.repeat(64),snapshot_digest:'b'.repeat(64),
    review_plan,rows:listing.listings};
}
test('reviewed events cannot overwrite a listing or change their reviewed projection',()=>{
  const plan=fixture();
  assert.equal(prepareLinkedLegacyEvents(plan,[]).ok,true);
  assert.equal(prepareLinkedLegacyEvents(plan,[{id}]).code,'LINKED_LEGACY_EVENT_CONFLICT');
  assert.equal(prepareLinkedLegacyEvents(fixture(reviewer),[]).code,'LINKED_LEGACY_EVENT_CONFLICT');
  assert.equal(prepareLinkedLegacyEvents({...plan,rows:[{...plan.rows[0],status:'active'}]},[]).ok,false);
});
test('event import refuses an unprivileged reviewer before any write',async()=>{
  const sql=async()=>[[{school_id:'school',role:'student',active:true}]];
  sql.begin=()=>{throw Error('unexpected write');};
  assert.equal((await createLinkedLegacyEventImporter(sql,[]).importBatch(fixture())).code,
    'LINKED_LEGACY_EVENT_REVIEWER_UNAUTHORIZED');
});
test('event import requires the verified original organizer link',async()=>{
  const sql=async strings=>[strings[0].includes('role,active')?[{school_id:'school',role:'school_admin',active:true}]
    :strings[0].includes('fam_user_profiles')?[{school_id:'school',active:true,issuer:'issuer',subject:'subject'}]:[]];
  sql.begin=()=>{throw Error('unexpected write');};
  assert.equal((await createLinkedLegacyEventImporter(sql,[]).importBatch(fixture())).code,
    'LINKED_LEGACY_EVENT_OWNER_PROOF_MISSING');
});
