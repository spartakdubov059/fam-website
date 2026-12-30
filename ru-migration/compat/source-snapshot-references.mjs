// Source IDs are used only to check relationships in the same export.
// They do not prove ownership of a replacement login or grant any role.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = () => ({ ok: false, code: 'SOURCE_SNAPSHOT_REFERENCES_REQUIRED', live_import_authorized: false });
const userAndSchool = new Set(['listing-source-export.mjs', 'idea-source-export.mjs', 'message-source-export.mjs']);
const usersOnly = new Set(['favorite-source-export.mjs', 'feedback-source-export.mjs']);
const listingShape = new Set(['favorite-source-export.mjs', 'feedback-source-export.mjs', 'message-source-export.mjs']);

export function createSourceSnapshotReferences() {
  let schools, profiles, listings, ideas, ideaMedia;
  return Object.freeze({
    record(name, result) {
      if (result?.ok !== true || result.live_import_authorized !== false) return false;
      if (name === 'school-catalog-source-export.mjs') {
        if (result.code !== 'SCHOOL_CATALOG_SOURCE_EXPORTED' || !Array.isArray(result.mapping?.rows)
            || !result.mapping.rows.length || result.mapping.rows.length > 10000) return false;
        const ids = result.mapping.rows.map(row => row?.id);
        if (ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 128)
            || new Set(ids).size !== ids.length) return false;
        schools = new Set(ids);
      }
      if (name === 'legacy-profile-source-export.mjs') {
        if (!schools || result.code !== 'LEGACY_PROFILES_EXPORTED' || !Array.isArray(result.stage_snapshots)
            || result.stage_snapshots.length > 10000) return false;
        const rows = result.stage_snapshots.map(item => ({ user_id: item?.profile?.id, school_id: item?.profile?.school_id }));
        if (rows.some(row => !uuid.test(row.user_id ?? '') || typeof row.school_id !== 'string'
            || !schools.has(row.school_id))
            || new Set(rows.map(row => row.user_id)).size !== rows.length) return false;
        profiles = structuredClone(rows);
      }
      if (name === 'listing-source-export.mjs') {
        if (!profiles || result.code !== 'LISTING_SOURCE_EXPORTED' || !Array.isArray(result.mapping?.listings)
            || result.mapping.listings.length > 10000) return false;
        const owners = new Map(profiles.map(row => [row.user_id, row.school_id]));
        const rows = result.mapping.listings.map(row => ({ listing_id: row?.id, owner_id: row?.user_id, school_id: row?.school_id }));
        if (rows.some(row => !uuid.test(row.listing_id ?? '') || !uuid.test(row.owner_id ?? '')
            || !owners.has(row.owner_id) || owners.get(row.owner_id) !== row.school_id)
            || new Set(rows.map(row => row.listing_id)).size !== rows.length) return false;
        listings = structuredClone(rows);
      }
      if (name === 'idea-source-export.mjs') {
        if (!profiles || result.code !== 'IDEA_SOURCE_EXPORTED' || !Array.isArray(result.queue_references)
            || result.queue_references.length > 10000 || result.media?.ok !== true
            || !Array.isArray(result.media.idea_images) || !Array.isArray(result.media.image_integrity)) return false;
        const owners = new Map(profiles.map(row => [row.user_id, row.school_id]));
        const rows = result.queue_references;
        if (rows.some(row => !uuid.test(row?.id ?? '') || !uuid.test(row?.user_id ?? '')
            || !owners.has(row.user_id) || owners.get(row.user_id) !== row.school_id
            || !Array.isArray(row.image_paths) || row.image_paths.length > 20
            || row.image_paths.some(path => typeof path !== 'string' || path.length > 2048))
            || new Set(rows.map(row => row.id)).size !== rows.length) return false;
        ideas = structuredClone(rows);
        ideaMedia = structuredClone(result.media);
      }
      return true;
    },
    options(name) {
      if (name === 'legacy-event-source-export.mjs')
        return listings ? { existingListingIds: new Set(listings.map(row => row.listing_id)) } : null;
      if (name === 'idea-queue-source-export.mjs')
        return ideas && ideaMedia ? { ideas: structuredClone(ideas), mediaPlan: structuredClone(ideaMedia) } : null;
      if (name === 'legacy-profile-source-export.mjs')
        return schools ? { schoolIds: [...schools] } : null;
      if (!userAndSchool.has(name) && !usersOnly.has(name)) return {};
      if (!profiles || (listingShape.has(name) && !listings)) return null;
      const users = userAndSchool.has(name) ? structuredClone(profiles) : profiles.map(({ user_id }) => ({ user_id }));
      if (!listingShape.has(name)) return { profiles: users };
      const refs = name === 'favorite-source-export.mjs' ? listings.map(({ listing_id }) => ({ listing_id }))
        : name === 'feedback-source-export.mjs' ? listings.map(({ listing_id }) => ({ id: listing_id }))
          : structuredClone(listings);
      return { profiles: users, listings: refs };
    },
    fail,
  });
}
