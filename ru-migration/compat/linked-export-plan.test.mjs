import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { prepareLinkedExportPlan } from './linked-export-plan.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function batch(exports = [], evidence = []) {
  return { ok: true, code: 'COORDINATED_SOURCES_EXPORTED', live_import_authorized: false,
    exports, evidence, manifest_digest: hash(['fam-ru-coordinated-export-v3', null, evidence]) };
}
test('rejects missing scope, modified evidence and duplicate exports', () => {
  assert.equal(prepareLinkedExportPlan(batch(), { requireCatalogScope: false }).code, 'LINKED_EXPORT_MISSING');
  const changed = batch([], [{ tables: ['public.listings'], digest: 'a'.repeat(64) }]);
  changed.evidence[0].digest = 'b'.repeat(64);
  assert.equal(prepareLinkedExportPlan(changed, { requireCatalogScope: false }).code, 'COORDINATED_MANIFEST_MISMATCH');
  const exportResult = { ok: true, live_import_authorized: false, code: 'LISTING_SOURCE_EXPORTED' };
  assert.equal(prepareLinkedExportPlan(batch([exportResult, exportResult]), { requireCatalogScope: false }).code, 'INVALID_OR_DUPLICATE_EXPORT');
});
test('requires evidence from the matching source and refuses live authorization', () => {
  const result = { ok: true, live_import_authorized: false, code: 'LISTING_SOURCE_EXPORTED',
    source_table: 'public.listings', source_digest: 'a'.repeat(64), mapping: { ok: true, live_import_authorized: false } };
  assert.equal(prepareLinkedExportPlan(batch([result]), { requireCatalogScope: false }).code, 'LINKED_EXPORT_EVIDENCE_MISMATCH');
  assert.equal(prepareLinkedExportPlan({ ...batch(), live_import_authorized: true }, { requireCatalogScope: false }).code, 'INVALID_COORDINATED_EXPORT');
});

test('catalog-scoped export cannot produce a ready plan without source coverage', () => {
  const scope = 'a'.repeat(64);
  const incomplete = { ...batch(), scope_digest: scope,
    manifest_digest: hash(['fam-ru-coordinated-export-v3', scope, []]) };
  const result = prepareLinkedExportPlan(incomplete);
  assert.equal(result.ok, false);
  assert.equal(result.live_cutover_authorized, false);
});

test('strict catalog mode rejects a missing scope before processing exports', () => {
  assert.equal(prepareLinkedExportPlan(batch(), { requireCatalogScope: true }).code, 'CATALOG_SCOPE_REQUIRED');
});

test('default planning requires a catalog scope', () => {
  assert.equal(prepareLinkedExportPlan(batch()).code, 'CATALOG_SCOPE_REQUIRED');
});
