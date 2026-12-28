import { createHash, timingSafeEqual } from 'node:crypto';
import { sealSyntheticBackup, openSyntheticBackup } from './synthetic-backup-encryption.mjs';
import { prepareLinkedExportPlan } from './linked-export-plan.mjs';
import {readSyntheticCatalogIdentityEvidence,checkSyntheticCatalogAccountCoverage} from './synthetic-linked-identity-backup.mjs';
import { rehearseSyntheticLinkedMigration, backupSyntheticLinkedMigration, decodeSyntheticLinkedBackup,
  SYNTHETIC_CATALOG_STEP_COUNT, SYNTHETIC_CATALOG_STEP_NAMES, syntheticCatalogPlan } from './synthetic-linked-rehearsal.mjs';

// The complete-catalog entry point never accepts caller-supplied partial plans.
// The lower-level runner remains available for isolated domain fixtures.
export async function rehearseSyntheticCatalogMigration({ batch, sql, runId, mediaStore, beforeImport, afterImport, linkSyntheticIdentities } = {}) {
  const prepared = prepareLinkedExportPlan(batch);
  if (!prepared.ok) return prepared;
  if (prepared.separate_exports.length !== 0)
    return { ok: false, code: 'CATALOG_EXPORTS_NOT_CONSUMED', live_cutover_authorized: false };
  return rehearseWithAccountCoverage({ sql, runId, mediaStore, beforeImport, afterImport, linkSyntheticIdentities, plans: prepared.plans });
}

// Require independently proved links even for accounts without dependent rows.
async function rehearseWithAccountCoverage({sql,runId,mediaStore,plans,beforeImport,afterImport,linkSyntheticIdentities}){
  const fail=code=>({ok:false,code,live_cutover_authorized:false});
  if((beforeImport!==undefined&&typeof beforeImport!=='function')
    ||(linkSyntheticIdentities!==undefined&&typeof linkSyntheticIdentities!=='function'))return fail('INVALID_CATALOG_ACCOUNT_GATE');
  // Preserve the linked-plan validation result for malformed archives before
  // inspecting the profile scope. Full domain validation still runs below.
  if(!Array.isArray(plans)||plans.length!==SYNTHETIC_CATALOG_STEP_COUNT
    ||plans.some(plan=>plan?.ok!==true||plan.live_import_authorized!==false))
    return fail('INVALID_SYNTHETIC_LINKED_PLAN');
  // Check source status before any target writes, including school staging.
  const profilePlan=syntheticCatalogPlan(plans,'legacy_profiles');
  const sourceCoverage=checkSyntheticCatalogAccountCoverage(profilePlan,[]);
  if(!sourceCoverage.ok)return fail(sourceCoverage.code);
  if(sourceCoverage.review_required.length)return fail('CATALOG_RESTRICTED_ACCOUNTS_REQUIRE_REVIEW');
  let blocked=null,checked=false;
  async function check(allowLink){
    const read=await readSyntheticCatalogIdentityEvidence(sql,profilePlan);
    if(!read.ok)return read.code;
    let coverage=checkSyntheticCatalogAccountCoverage(profilePlan,read.identities);
    if(!coverage.ok)return coverage.code;
    if(coverage.missing_user_ids.length&&allowLink&&linkSyntheticIdentities){
      await linkSyntheticIdentities({sql,missingUserIds:[...coverage.missing_user_ids]});
      const verified=await readSyntheticCatalogIdentityEvidence(sql,profilePlan);
      if(!verified.ok)return verified.code;
      coverage=checkSyntheticCatalogAccountCoverage(profilePlan,verified.identities);
      if(!coverage.ok)return coverage.code;
    }
    return coverage.missing_user_ids.length?'CATALOG_ACCOUNT_LINKS_REQUIRED':null;
  }
  try{
    const result=await rehearseSyntheticLinkedMigration({sql,runId,mediaStore,plans,
      async beforeImport(step){
        // Recovery may establish independently verified links in this hook.
        // The coverage check below must still pass before the next write.
        if(beforeImport)await beforeImport(step);
        if(step!=='school_catalog'&&step!=='legacy_profiles'){
          blocked=await check(!checked);
          if(blocked)throw Error('catalog_account_coverage_required');
          checked=true;
        }
      },
      async afterImport(step){
        if(afterImport)await afterImport(step);
        if(step!=='school_catalog'&&step!=='legacy_profiles'){
          blocked=await check(false);
          if(blocked)throw Error('catalog_account_coverage_required');
        }
      }});
    if(blocked)return fail(blocked);
    if(result.ok){
      blocked=await check(false);
      if(blocked)return fail(blocked);
    }
    return result;
  }catch{return fail('CATALOG_ACCOUNT_VERIFICATION_FAILED');}
}

// Small, disposable rehearsal only. All nested importer transactions share
// one YDB transaction; any failed step must throw to prevent its commit.
// Large migrations use the checkpointed path and need separate rollback planning.
export async function rehearseAtomicSyntheticCatalogMigration(options = {}) {
  return runAtomicSyntheticCatalogMigration(options, false);
}

// Execute and verify the entire small synthetic catalog, then deliberately
// abort its transaction. No object-storage writes or compensating deletes.
export async function rehearseAndRollbackAtomicSyntheticCatalogMigration(options = {}) {
  return runAtomicSyntheticCatalogMigration(options, true);
}

async function runAtomicSyntheticCatalogMigration({ batch, sql, runId, mediaStore, interruptAfter, linkSyntheticIdentities } = {}, rollbackOnSuccess) {
  const fail = code => ({ ok: false, code, live_cutover_authorized: false });
  if (typeof sql !== 'function' || typeof sql.begin !== 'function' || typeof mediaStore?.get !== 'function'
    || typeof runId !== 'string' || !/^synthetic-linked-[a-z0-9-]{8,80}$/.test(runId)
    || (interruptAfter !== undefined && !SYNTHETIC_CATALOG_STEP_NAMES.includes(interruptAfter)))
    return fail('INVALID_ATOMIC_CATALOG_INPUT');
  const prepared = prepareLinkedExportPlan(batch);
  if (!prepared.ok) return prepared;
  if (prepared.separate_exports.length || prepared.plans.length !== SYNTHETIC_CATALOG_STEP_COUNT
    || Buffer.byteLength(JSON.stringify(prepared.plans)) > 256 * 1024)
    return fail('ATOMIC_CATALOG_SCOPE_EXCEEDED');
  let outcome, fresh = false, notFresh = false;
  try {
    await sql.begin(async tx => {
      const existing = (await tx`SELECT step_number FROM fam_linked_rehearsal_checkpoints WHERE run_id = ${runId} LIMIT 1;`)[0];
      if (!Array.isArray(existing)) throw Error('checkpoint_read_failed');
      if (existing.length) { notFresh = true; throw Error('atomic_run_not_fresh'); }
      fresh = true;
      const shared = (strings, ...values) => tx(strings, ...values);
      shared.begin = callback => callback(shared);
      outcome = await rehearseWithAccountCoverage({ sql: shared, runId, plans: prepared.plans, linkSyntheticIdentities,
        mediaStore: { get: key => mediaStore.get(key), async delete() { throw Error('media deletion forbidden'); } },
        async afterImport(step) { if (step === interruptAfter) throw Error('synthetic interruption'); },
      });
      if (!outcome.ok) throw Error('atomic rehearsal aborted');
      if (rollbackOnSuccess) {
        throw Error('synthetic_verified_rollback');
      }
    });
    if (rollbackOnSuccess) return fail('ATOMIC_CATALOG_ROLLBACK_UNCONFIRMED');
    return outcome;
  } catch {
    if (notFresh) return fail('ATOMIC_CATALOG_RUN_NOT_FRESH');
    if (!fresh) return fail('ATOMIC_CATALOG_UNAVAILABLE');
    // The fresh run's checkpoint is written in the same transaction as the
    // imports. A failed or ambiguous commit must be checked outside it.
    try {
      const remaining = (await sql`SELECT step_number FROM fam_linked_rehearsal_checkpoints WHERE run_id = ${runId} LIMIT 1;`)[0];
      if (!Array.isArray(remaining) || remaining.length) return fail('ATOMIC_CATALOG_ROLLBACK_UNCONFIRMED');
      if (outcome?.ok && rollbackOnSuccess) {
        return { ...outcome, code: 'SYNTHETIC_CATALOG_VERIFIED_AND_ROLLED_BACK', rolled_back: true };
      }
      return { ...fail('ATOMIC_CATALOG_ROLLED_BACK'), ...(outcome?.step ? { step: outcome.step } : {}),
        ...(outcome?.code ? { reason: outcome.code } : {}) };
    } catch { return fail('ATOMIC_CATALOG_ROLLBACK_UNCONFIRMED'); }
  }
}

// Catalog recovery accepts only complete backups. A verified digest is required
// from separate trusted storage, as with the underlying synthetic backup format.
export async function backupSyntheticCatalogMigration(options = {}) {
  if (!Array.isArray(options.plans) || options.plans.length !== SYNTHETIC_CATALOG_STEP_COUNT)
    return { ok: false, code: 'CATALOG_BACKUP_COVERAGE_REQUIRED', live_cutover_authorized: false };
  const coverage=checkSyntheticCatalogAccountCoverage(syntheticCatalogPlan(options.plans,'legacy_profiles'),[]);
  if(!coverage.ok)return coverage;
  if(coverage.review_required.length)return {ok:false,code:'CATALOG_RESTRICTED_ACCOUNTS_REQUIRE_REVIEW',live_cutover_authorized:false};
  return backupSyntheticLinkedMigration(options);
}

export async function restoreSyntheticCatalogBackup({ sql, runId, bytes, sha256, maxBytes, mediaStore, beforeImport, afterImport, linkSyntheticIdentities } = {}) {
  const decoded = decodeSyntheticLinkedBackup(bytes, sha256, { maxBytes });
  if (!decoded.ok) return decoded;
  if (decoded.plans.length !== SYNTHETIC_CATALOG_STEP_COUNT)
    return { ok: false, code: 'CATALOG_BACKUP_COVERAGE_REQUIRED', live_cutover_authorized: false };
  return rehearseWithAccountCoverage({ sql, runId, mediaStore, beforeImport, afterImport,
    linkSyntheticIdentities, plans: decoded.plans });
}

// Keys and ciphertext digests must be stored separately by the operator.
export async function sealSyntheticCatalogBackup({ key, ...options } = {}) {
  const backup = await backupSyntheticCatalogMigration(options);
  if (!backup.ok) return backup;
  const sealed = sealSyntheticBackup(backup.bytes, key, 'records');
  if (!sealed.ok) return sealed;
  return { ...sealed, sha256: createHash('sha256').update(sealed.bytes).digest('hex') };
}

export async function openSyntheticCatalogBackup({ bytes, sha256, key, ...options } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 8 * 1024 * 1024 + 128
      || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))
    return { ok: false, code: 'INVALID_CATALOG_ENVELOPE', live_cutover_authorized: false };
  const digest = createHash('sha256').update(bytes).digest();
  if (!timingSafeEqual(digest, Buffer.from(sha256, 'hex')))
    return { ok: false, code: 'CATALOG_ENVELOPE_DIGEST_MISMATCH', live_cutover_authorized: false };
  const opened = openSyntheticBackup(bytes, key, 'records');
  if (!opened.ok) return opened;
  const plaintextDigest = createHash('sha256').update(opened.bytes).digest('hex');
  return restoreSyntheticCatalogBackup({ ...options, bytes: opened.bytes, sha256: plaintextDigest });
}
