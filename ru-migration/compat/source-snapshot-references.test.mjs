import test from 'node:test';
import assert from 'node:assert/strict';
import { createSourceSnapshotReferences } from './source-snapshot-references.mjs';

const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const listing = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const schools = () => ({ ok: true, code: 'SCHOOL_CATALOG_SOURCE_EXPORTED', live_import_authorized: false,
  mapping: { rows: [{ id: 'school-1' }] } });
const profile = () => ({ ok: true, code: 'LEGACY_PROFILES_EXPORTED', live_import_authorized: false,
  stage_snapshots: [{ profile: { id: user, school_id: 'school-1' } }] });
const listings = () => ({ ok: true, code: 'LISTING_SOURCE_EXPORTED', live_import_authorized: false,
  mapping: { listings: [{ id: listing, user_id: user, school_id: 'school-1' }] } });

test('relationship projections require the same exported profiles and listings', () => {
  const refs = createSourceSnapshotReferences();
  assert.equal(refs.record('legacy-profile-source-export.mjs', profile()), false);
  assert.equal(refs.record('school-catalog-source-export.mjs', schools()), true);
  assert.deepEqual(refs.options('legacy-profile-source-export.mjs'), { schoolIds: ['school-1'] });
  assert.equal(refs.options('listing-source-export.mjs'), null);
  assert.equal(refs.record('listing-source-export.mjs', listings()), false);
  const source = profile();
  assert.equal(refs.record('legacy-profile-source-export.mjs', source), true);
  source.stage_snapshots[0].profile.school_id = 'changed';
  assert.deepEqual(refs.options('listing-source-export.mjs'), { profiles: [{ user_id: user, school_id: 'school-1' }] });
  assert.equal(refs.options('message-source-export.mjs'), null);
  assert.equal(refs.record('listing-source-export.mjs', listings()), true);
  assert.deepEqual(refs.options('favorite-source-export.mjs'), { profiles: [{ user_id: user }], listings: [{ listing_id: listing }] });
  assert.deepEqual(refs.options('feedback-source-export.mjs'), { profiles: [{ user_id: user }], listings: [{ id: listing }] });
  const messages = refs.options('message-source-export.mjs');
  assert.deepEqual(messages.listings, [{ listing_id: listing, owner_id: user, school_id: 'school-1' }]);
  messages.listings[0].school_id = 'changed';
  assert.equal(refs.options('message-source-export.mjs').listings[0].school_id, 'school-1');
  assert.deepEqual(refs.options('suspension-source-export.mjs'), {}, 'source IDs never establish linked identities');
});

test('duplicate or foreign source relationships are rejected', () => {
  const refs = createSourceSnapshotReferences();
  assert.equal(refs.record('school-catalog-source-export.mjs', schools()), true);
  const duplicate = profile(); duplicate.stage_snapshots.push(duplicate.stage_snapshots[0]);
  assert.equal(refs.record('legacy-profile-source-export.mjs', duplicate), false);
  assert.equal(refs.record('legacy-profile-source-export.mjs', profile()), true);
  const foreign = listings(); foreign.mapping.listings[0].school_id = 'other-school';
  assert.equal(refs.record('listing-source-export.mjs', foreign), false);
  assert.equal(refs.options('message-source-export.mjs'), null);
});

test('event and idea queue references come only from the same exported snapshot', () => {
  const refs = createSourceSnapshotReferences();
  assert.equal(refs.options('legacy-event-source-export.mjs'), null);
  assert.equal(refs.options('idea-queue-source-export.mjs'), null);
  assert.equal(refs.record('school-catalog-source-export.mjs', schools()), true);
  assert.equal(refs.record('legacy-profile-source-export.mjs', profile()), true);
  assert.equal(refs.record('listing-source-export.mjs', listings()), true);
  const event = refs.options('legacy-event-source-export.mjs');
  assert.deepEqual([...event.existingListingIds], [listing]);
  event.existingListingIds.clear();
  assert.equal(refs.options('legacy-event-source-export.mjs').existingListingIds.size, 1);
  const idea = {ok:true, code:'IDEA_SOURCE_EXPORTED', live_import_authorized:false,
    queue_references:[{id:listing,user_id:user,school_id:'school-1',image_paths:['private/example.webp']}],
    media:{ok:true,idea_images:[],image_integrity:[]}};
  const foreign=structuredClone(idea); foreign.queue_references[0].school_id='other';
  assert.equal(refs.record('idea-source-export.mjs',foreign),false);
  assert.equal(refs.record('idea-source-export.mjs',idea),true);
  idea.queue_references[0].image_paths[0]='changed';
  const queue=refs.options('idea-queue-source-export.mjs');
  assert.equal(queue.ideas[0].image_paths[0],'private/example.webp');
  queue.mediaPlan.idea_images.push({});
  assert.equal(refs.options('idea-queue-source-export.mjs').mediaPlan.idea_images.length,0);
});
