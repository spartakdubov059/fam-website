import { createHash, timingSafeEqual } from 'node:crypto';
import { verifyLegacyEventImageInventoryEvidence } from './legacy-event-image-inventory.mjs';
import { sealSyntheticBackup, openSyntheticBackup } from './synthetic-backup-encryption.mjs';
import { sealSyntheticCatalogBundle, decodeSyntheticCatalogBundleWithParts, restoreSyntheticCatalogBundle } from './synthetic-catalog-backup-bundle.mjs';
import { sealSyntheticEventImageBackup, decodeSyntheticEventImageBackup, restoreSyntheticEventImageBackup } from './synthetic-event-image-backup.mjs';
import { sealSyntheticChunkedEventImages, decodeSyntheticChunkedEventImages,
  verifySyntheticChunkedEventImages, restoreSyntheticChunkedEventImages } from './synthetic-chunked-event-images.mjs';
import { encodeAgentEventBackup, decodeAgentEventBackup } from './legacy-agent-event-backup.mjs';
import { decodeSyntheticLinkedBackup, syntheticCatalogPlan } from './synthetic-linked-rehearsal.mjs';
import { checkSyntheticContentInventory } from './synthetic-content-inventory.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fail = code => ({ok:false,code,live_cutover_authorized:false});
const exact = (obj,keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj,key));
const digestMatches = (bytes,digest) => Buffer.isBuffer(bytes) && hex(digest)
  && timingSafeEqual(Buffer.from(hash(bytes),'hex'),Buffer.from(digest,'hex'));
const ownersFromCatalog = catalog => new Set(catalog.mediaInput.profileExport.stage_snapshots.map(row=>row.profile.id));
function agentArchiveFromCatalog(catalog,linked=decodeSyntheticLinkedBackup(catalog.records.bytes,catalog.records.sha256,{maxBytes:catalog.records.maxBytes})) {
  if(!linked.ok)return fail('AGENT_EVENT_ARCHIVE_REQUIRED');
  const plan=syntheticCatalogPlan(linked.plans,'agent_event_archive');
  if(!plan)return fail('AGENT_EVENT_ARCHIVE_REQUIRED');
  return encodeAgentEventBackup(plan);
}

// A complete synthetic backup requires an independently verified bucket inventory,
// including an explicit empty inventory. Catalog media alone misses orphan objects.
export async function sealSyntheticFullMigrationBackup({catalogOptions,eventInventory,readArchivedObject,eventParts,key} = {}) {
  if(!encodeAgentEventBackup(syntheticCatalogPlan(catalogOptions?.plans,'agent_event_archive')).ok)return fail('AGENT_EVENT_ARCHIVE_REQUIRED');
  if (!verifyLegacyEventImageInventoryEvidence(eventInventory) || !eventInventory?.ok || eventInventory.code !== 'LEGACY_EVENT_IMAGE_INVENTORY_MIGRATED'
    || !Array.isArray(eventInventory.manifest) || eventInventory.source_object_count !== eventInventory.manifest.length
    || !hex(eventInventory.source_inventory_digest) || !hex(eventInventory.source_content_digest))
    return fail('EVENT_IMAGE_INVENTORY_REQUIRED');
  const catalog = await sealSyntheticCatalogBundle({...catalogOptions,key});
  if (!catalog.ok) return catalog;
  const decoded = await decodeSyntheticCatalogBundleWithParts({...catalog,key,readRecordPart:catalogOptions?.recordParts?.readPart});
  if (!decoded.ok) return decoded;
  const agent=agentArchiveFromCatalog(decoded);
  if(!agent.ok)return agent;
  const imageOptions = {manifest:eventInventory.manifest,
    manifestSha256:eventInventory.manifest_sha256,targetProfileIds:ownersFromCatalog(decoded),
    readObject:readArchivedObject,key};
  const event = eventParts
    ? await sealSyntheticChunkedEventImages({...imageOptions,putPartIfAbsent:eventParts.putPartIfAbsent,readPart:eventParts.readPart})
    : await sealSyntheticEventImageBackup(imageOptions);
  if (!event.ok) return event;
  const payload = Buffer.from(JSON.stringify({version:4,agent_sha256:agent.sha256,
    event_format:eventParts?'chunked':'inline',catalog:catalog.bytes.toString('base64'),
    catalog_sha256:catalog.sha256,event:event.bytes.toString('base64'),event_sha256:event.sha256,
    source_inventory_digest:eventInventory.source_inventory_digest,source_content_digest:eventInventory.source_content_digest,
    manifest_sha256:eventInventory.manifest_sha256,object_count:eventInventory.source_object_count}));
  const sealed = sealSyntheticBackup(payload,key,'bundle');
  return sealed.ok ? {...sealed,sha256:hash(sealed.bytes)} : sealed;
}

export async function decodeSyntheticFullMigrationBackup({bytes,sha256,key,readRecordPart} = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 28*1024*1024+64 || !digestMatches(bytes,sha256))
    return fail('INVALID_FULL_MIGRATION_BACKUP');
  const opened = openSyntheticBackup(bytes,key,'bundle');
  if (!opened.ok) return opened;
  try {
    const p = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.bytes));
    const fields = ['version','catalog','catalog_sha256','event','event_sha256','source_inventory_digest',
      'source_content_digest','manifest_sha256','object_count'];
    if (p?.version >= 2) fields.push('event_format');
    if (p?.version === 3) fields.push('agent','agent_sha256');
    if (p?.version === 4) fields.push('agent_sha256');
    if (!exact(p,fields) || ![1,2,3,4].includes(p.version) || p.version >= 2 && !['inline','chunked'].includes(p.event_format)
      || !hex(p.source_inventory_digest) || !hex(p.source_content_digest) || !hex(p.manifest_sha256)
      || !Number.isSafeInteger(p.object_count) || p.object_count < 0 || p.object_count > 10000)
      return fail('INVALID_FULL_MIGRATION_BACKUP');
    const decode = (value,max) => {
      if (typeof value !== 'string' || value.length > 4*Math.ceil(max/3)) throw Error();
      const b = Buffer.from(value,'base64');
      if (!b.length || b.length > max || b.toString('base64') !== value) throw Error();
      return b;
    };
    const catalog = {bytes:decode(p.catalog,28*1024*1024+64),sha256:p.catalog_sha256};
    const event = {bytes:decode(p.event,12*1024*1024+64),sha256:p.event_sha256};
    const decoded = await decodeSyntheticCatalogBundleWithParts({...catalog,key,readRecordPart});
    if (!decoded.ok) return decoded;
    const records=decodeSyntheticLinkedBackup(decoded.records.bytes,decoded.records.sha256,{maxBytes:decoded.records.maxBytes});
    if(!records.ok)return records;
    const agent=agentArchiveFromCatalog(decoded,records);
    if(!agent.ok)return agent;
    // Older v3 duplicated the archive. Reject disagreement with the
    // coordinated catalog rather than restoring two independent snapshots.
    if(p.version>=3&&p.agent_sha256!==agent.sha256)return fail('AGENT_EVENT_ARCHIVE_MISMATCH');
    if(p.version===3){
      const duplicate=decodeAgentEventBackup(decode(p.agent,8*1024*1024),p.agent_sha256);
      if(!duplicate.ok)return duplicate;
    }
    const targetProfileIds = ownersFromCatalog(decoded);
    const eventFormat = p.event_format ?? 'inline';
    const images = eventFormat === 'chunked' ? decodeSyntheticChunkedEventImages({...event,key,targetProfileIds})
      : await decodeSyntheticEventImageBackup({...event,key,targetProfileIds});
    const count = eventFormat === 'chunked' ? images.manifest?.length : images.images?.length;
    if (!images.ok || images.manifest_sha256 !== p.manifest_sha256 || count !== p.object_count)
      return fail('FULL_MIGRATION_EVENT_INVENTORY_MISMATCH');
    return {ok:true,catalog,event,catalogPlans:records.plans,agentEventArchive:decodeAgentEventBackup(agent.bytes,agent.sha256).plan,eventFormat,targetProfileIds,object_count:p.object_count,live_cutover_authorized:false};
  } catch { return fail('INVALID_FULL_MIGRATION_BACKUP'); }
}

// Validate both archives before any writes. Catalog identity checks remain
// mandatory. An interrupted image restore can be retried without overwriting.
export async function restoreSyntheticFullMigrationBackup({bytes,sha256,key,catalogRestore,
  readArchivedObject,putArchivedEventImage,readPart} = {}) {
  if (typeof catalogRestore?.sql !== 'function' || typeof catalogRestore.sql.begin !== 'function'
    || typeof readArchivedObject !== 'function' || typeof putArchivedEventImage !== 'function')
    return fail('INVALID_FULL_MIGRATION_RESTORE');
  const decoded = await decodeSyntheticFullMigrationBackup({bytes,sha256,key,readRecordPart:catalogRestore.readRecordPart});
  if (!decoded.ok) return decoded;
  const inventory=await checkSyntheticContentInventory(catalogRestore.sql,decoded.catalogPlans);
  if(!inventory.ok)return inventory;
  if (decoded.eventFormat === 'chunked') {
    const verified = await verifySyntheticChunkedEventImages({...decoded.event,key,
      targetProfileIds:decoded.targetProfileIds,readPart});
    if (!verified.ok) return verified;
  }
  const catalog = await restoreSyntheticCatalogBundle({...catalogRestore,...decoded.catalog,key,requireCompleteIdentityInventory:true});
  if (!catalog.ok) return catalog;
  const confirmed=await checkSyntheticContentInventory(catalogRestore.sql,decoded.catalogPlans,{complete:true});
  if(!confirmed.ok)return {...confirmed,catalog_restored:true};
  const imageOptions = {...decoded.event,key,targetProfileIds:decoded.targetProfileIds,
    readObject:readArchivedObject,putArchivedEventImage};
  const images = decoded.eventFormat === 'chunked'
    ? await restoreSyntheticChunkedEventImages({...imageOptions,readPart})
    : await restoreSyntheticEventImageBackup(imageOptions);
  if (!images.ok) return {...images,catalog_restored:true};
  // The catalog's agent_event_archive step already imports and verifies this
  // exact snapshot. Do not execute a second independent archive import.
  const agentEvents={verified:true,records:decoded.agentEventArchive.rows.length};
  return {ok:true,code:'SYNTHETIC_FULL_MIGRATION_RESTORED',catalog,images,agentEvents,live_cutover_authorized:false};
}
