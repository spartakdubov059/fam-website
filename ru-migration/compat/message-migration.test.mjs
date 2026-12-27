import assert from 'node:assert/strict';
import { test } from 'node:test';
import {readFileSync} from 'node:fs';
import { legacyMessageReviewDigest, mapLegacyMessages } from './message-migration.mjs';

const sender='11111111-1111-4111-8111-111111111111';
const receiver='22222222-2222-4222-8222-222222222222';
const outsider='33333333-3333-4333-8333-333333333333';
const listingId='44444444-4444-4444-8444-444444444444';
const messageId='55555555-5555-4555-8555-555555555555';
const profiles=[{user_id:sender,school_id:'synthetic-school'},{user_id:receiver,school_id:'synthetic-school'},
  {user_id:outsider,school_id:'other-synthetic-school'}];
const listings=[{listing_id:listingId,owner_id:receiver,school_id:'synthetic-school'}];
const row=overrides=>({id:messageId,sender_id:sender,receiver_id:receiver,listing_id:listingId,
  body:'Синтетическое сообщение',is_read:true,created_at:'2026-11-30T12:34:56.123Z',...overrides});
const review=rows=>({reviewManifest:rows.map(item=>({source_id:item.id,
  source_sha256:legacyMessageReviewDigest(item),decision:'approved'}))});

test('message mapper preserves IDs, text, read state, timestamp, and linked listing',()=>{
  const rows=[row()];
  const result=mapLegacyMessages(rows,{profiles,listings,...review(rows)});
  assert.equal(result.ok,true);
  assert.equal(result.live_import_authorized,false);
  assert.deepEqual(result.rows,[{...row(),school_id:'synthetic-school'}]);
});

test('message mapper maps a null listing to the isolated backend empty-key representation',()=>{
  const rows=[row({listing_id:null})];
  const result=mapLegacyMessages(rows,{profiles,listings,...review(rows)});
  assert.equal(result.ok,true);
  assert.equal(result.rows[0].listing_id,'');
});

test('message mapper preserves a deleted participant only when the remaining participant is linked',()=>{
  const rows=[row({sender_id:null,receiver_id:receiver,listing_id:null})];
  const result=mapLegacyMessages(rows,{profiles,listings,...review(rows)});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.rows[0].sender_id,null);
  assert.equal(result.rows[0].receiver_id,receiver);assert.equal(result.rows[0].school_id,'synthetic-school');
  const orphan=[row({sender_id:null,receiver_id:null,listing_id:null})];
  assert.equal(mapLegacyMessages(orphan,{profiles,listings,...review(orphan)}).code,'INVALID_MESSAGE_ROW');
  const unlinked=[row({sender_id:null,receiver_id:'66666666-6666-4666-8666-666666666666',listing_id:null})];
  assert.equal(mapLegacyMessages(unlinked,{profiles,listings,...review(unlinked)}).code,'MESSAGE_PARTICIPANT_SCOPE_MISMATCH');
});

test('message mapper rejects cross-school participants, wrong listing scope, and unknown listing',()=>{
  const crossSchool=[row({receiver_id:outsider})],unknownListing=[row({listing_id:'66666666-6666-4666-8666-666666666666'})];
  assert.equal(mapLegacyMessages(crossSchool,{profiles,listings,...review(crossSchool)}).code,'MESSAGE_PARTICIPANT_SCOPE_MISMATCH');
  assert.equal(mapLegacyMessages(unknownListing,{profiles,listings,...review(unknownListing)}).code,'MESSAGE_LISTING_SCOPE_MISMATCH');
  assert.equal(mapLegacyMessages(unknownListing,{profiles,listings,...review(unknownListing)}).live_import_authorized,false);
});

test('message mapper rejects duplicate IDs, self-messages, invalid rows, and empty batches do not authorize import',()=>{
  const duplicate=[row(),row()],self=[row({receiver_id:sender})],invalid=[row({is_read:1})];
  assert.equal(mapLegacyMessages(duplicate,{profiles,listings,reviewManifest:review([duplicate[0]]).reviewManifest}).code,'DUPLICATE_MESSAGE_ID');
  assert.equal(mapLegacyMessages(self,{profiles,listings,...review(self)}).code,'MESSAGE_SELF_LINK');
  assert.equal(mapLegacyMessages(invalid,{profiles,listings,...review(invalid)}).code,'INVALID_MESSAGE_ROW');
  assert.equal(mapLegacyMessages([],{profiles,listings,reviewManifest:[]}).live_import_authorized,false);
});

test('message mapper fails closed until every row has a separate review decision',()=>{
  const messages=[row(),row({id:'66666666-6666-4666-8666-666666666666',listing_id:null})];
  assert.equal(mapLegacyMessages(messages,{profiles,listings,...review([messages[0]])}).code,'MESSAGE_REVIEW_REQUIRED');
  assert.equal(mapLegacyMessages(messages,{profiles,listings}).code,'INVALID_MESSAGE_INPUT');
  assert.equal(mapLegacyMessages(messages,{profiles,listings,reviewManifest:[...review(messages).reviewManifest,review(messages).reviewManifest[0]]}).code,'INVALID_MESSAGE_REVIEW_MANIFEST');
  assert.equal(mapLegacyMessages(messages,{profiles,listings,reviewManifest:messages.map(item=>({source_id:item.id,
    source_sha256:legacyMessageReviewDigest({...item,body:item.body+' изменено'}),decision:'approved'}))}).code,'MESSAGE_REVIEW_CONTENT_MISMATCH');
  assert.equal(mapLegacyMessages(messages,{profiles,listings,reviewManifest:messages.map(item=>({source_id:item.id,
    source_sha256:legacyMessageReviewDigest(item),decision:'rejected'}))}).code,'INVALID_MESSAGE_REVIEW_MANIFEST');
});

test('synthetic YDB rehearsal connects the source snapshot, reviewed mapper and target importer',()=>{
  const integration=readFileSync(new URL('./integration-synthetic-message-import.mjs',import.meta.url),'utf8');
  const workflow=readFileSync(new URL('../../.github/workflows/fam-ru-ydb-local.yml',import.meta.url),'utf8');
  assert.ok(integration.includes("import { exportLegacyMessages } from './message-source-export.mjs'"));
  assert.ok(integration.includes('await exportRows('));
  assert.ok(integration.includes('importer.importBatch(mapped)'));
  assert.ok(workflow.includes('integration-synthetic-message-import.mjs'));
  assert.ok(workflow.includes('54_message_nullable_deleted_participants.yql'));
});

test('historical listing references require exact separate review and never override a known listing',()=>{
  const messages=[row()];
  const orphan={source_id:messageId,source_sha256:legacyMessageReviewDigest(messages[0]),listing_id:listingId,
    school_id:'synthetic-school',decision:'retain_historical_reference'};
  const options={profiles,listings:[],...review(messages)};
  assert.equal(mapLegacyMessages(messages,options).code,'MESSAGE_LISTING_SCOPE_MISMATCH');
  const result=mapLegacyMessages(messages,{...options,orphanListingReviews:[orphan]});
  assert.equal(result.ok,true); assert.equal(result.rows[0].listing_id,listingId);
  assert.deepEqual(result.orphan_listing_references,[orphan]);
  assert.equal(mapLegacyMessages(messages,{...options,orphanListingReviews:[{...orphan,school_id:'other'}]}).ok,false);
  assert.equal(mapLegacyMessages(messages,{...options,orphanListingReviews:[{...orphan,source_sha256:'a'.repeat(64)}]}).ok,false);
  assert.equal(mapLegacyMessages(messages,{...options,listings,orphanListingReviews:[orphan]}).ok,false);
  assert.equal(mapLegacyMessages(messages,{...options,orphanListingReviews:[orphan,orphan]}).ok,false);
});
