// Account linking requires separately verified source and target proofs.
import { legacyProfileStageDigest, mapLegacyProfileForMigration } from '../services/legacy-profile-migration.mjs';
export function createYdbLegacyAccountLinkRepository(sql, { verifyAuthorityReceipt } = {}) {
  if(typeof sql!=='function'||typeof sql.begin!=='function')throw new TypeError('transactional query client required');
  const fail=()=>({ok:false,code:'LINK_UNAVAILABLE'});
  const hex64=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
  const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
  const rows=result=>{if(!Array.isArray(result)||!Array.isArray(result[0]))throw Error('invalid query result');return result[0];};
  const ordinary = p => p.role === 'student' && p.person_type === 'student'
    && p.staff_verification_status === 'not_required' && (p.staff_position === null || p.staff_position === '');
  async function reviewed(tx, p, issuer, subject) {
    if (typeof verifyAuthorityReceipt !== 'function'
        || (p.person_type === 'school_staff' && p.staff_verification_status !== 'approved')) return false;
    const receipts = rows(await tx`SELECT payload, signature FROM fam_legacy_migration_authority_receipts
      WHERE user_id = ${p.user_id} AND profile_version = ${p.profile_version}
        AND issuer = ${issuer} AND subject = ${subject} AND consumed = false LIMIT 2;`);
    return receipts.length === 1 && verifyAuthorityReceipt(receipts[0], {
      legacyUserId: p.user_id, profileVersion: p.profile_version,
      schoolId: p.school_id, role: p.role, personType: p.person_type, issuer, subject,
    }) === true;
  }
  return Object.freeze({
    async issueProofChallenge(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 4
          || !['challengeId', 'legacyUserId', 'issuer', 'subject'].every(key => Object.hasOwn(input, key))) return fail();
      const { challengeId, legacyUserId, issuer, subject } = input;
      if (!hex64(challengeId) || !uuid(legacyUserId) || issuer !== 'https://login.yandex.ru'
          || typeof subject !== 'string' || !/^\d{1,40}$/.test(subject)) return fail();
      try {
        return await sql.begin(async tx => {
          const profileRows = rows(await tx`SELECT user_id, profile_version, school_id, role, active, first_name, last_name,
            class_name, city, avatar_url, person_type, staff_position, staff_verification_status, link_eligible
            FROM fam_legacy_migration_profiles WHERE user_id = ${legacyUserId} AND active = true LIMIT 2;`);
          if (profileRows.length !== 1) return fail();
          const p = profileRows[0];
          const mapped = mapLegacyProfileForMigration({ id: p.user_id, school_id: p.school_id, role: p.role, active: p.active,
            first_name: p.first_name ?? null, last_name: p.last_name ?? null, class_name: p.class_name ?? null,
            city: p.city ?? null, avatar_url: p.avatar_url ?? null, person_type: p.person_type,
            staff_position: p.staff_position ?? null, staff_verification_status: p.staff_verification_status }, { schoolIds: [p.school_id] });
          const standard = ordinary(p);
          if (!mapped.ok || p.link_eligible !== true
              || legacyProfileStageDigest(mapped.profile, { linkEligible: p.link_eligible }) !== p.profile_version
              || (!standard && !await reviewed(tx, p, issuer, subject))) return fail();
          if (rows(await tx`SELECT user_id FROM fam_user_profiles WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`).length
              || rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${legacyUserId} LIMIT 1;`).length
              || rows(await tx`SELECT user_id FROM fam_legacy_migration_links WHERE user_id = ${legacyUserId} LIMIT 1;`).length
              || rows(await tx`SELECT challenge_id FROM fam_legacy_migration_challenges WHERE challenge_id = ${challengeId} LIMIT 1;`).length) return fail();
          const locks = rows(await tx`SELECT expires_at > CurrentUtcTimestamp() AS active FROM fam_legacy_migration_challenge_targets
            WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 2;`);
          if (locks.length > 1 || (locks.length && locks[0].active !== false)) return fail();
          await tx`INSERT INTO fam_legacy_migration_challenges (challenge_id, user_id, profile_version, issuer, subject, issued_at, expires_at, consumed)
            VALUES (${challengeId}, ${legacyUserId}, ${p.profile_version}, ${issuer}, ${subject}, CurrentUtcTimestamp(),
              Unwrap(CurrentUtcTimestamp() + Interval('PT5M')), false);`;
          await tx`UPSERT INTO fam_legacy_migration_challenge_targets (issuer, subject, challenge_id, expires_at)
            VALUES (${issuer}, ${subject}, ${challengeId}, Unwrap(CurrentUtcTimestamp() + Interval('PT5M')));`;
          return { ok: true, code: 'CHALLENGE_ISSUED' };
        });
      } catch { return fail(); }
    },
    // Only the trusted server may supply this projection to the proof verifier.
    // Old challenges without an issuance time cannot authorize a fresh login.
    async readProofChallenge(challengeId) {
      if (!hex64(challengeId)) return null;
      try {
        const found = rows(await sql`SELECT user_id, profile_version, issued_at, expires_at, consumed
          FROM fam_legacy_migration_challenges WHERE challenge_id = ${challengeId} LIMIT 2;`);
        if (found.length !== 1) return null;
        const row = found[0];
        if (!row.issued_at || !row.expires_at) return null;
        const issuedAtSeconds = Math.floor(new Date(row.issued_at).getTime() / 1000);
        const expiresAtSeconds = Math.floor(new Date(row.expires_at).getTime() / 1000);
        if (!Number.isSafeInteger(issuedAtSeconds) || !Number.isSafeInteger(expiresAtSeconds)) return null;
        return { challengeId, userId: row.user_id, profileVersion: row.profile_version,
          issuedAtSeconds, expiresAtSeconds, consumed: row.consumed };
      } catch { return null; }
    },
    async linkVerifiedAccount(input){
      if(!input||typeof input!=='object'||Array.isArray(input)||
         Object.keys(input).length!==5||!['challengeId','legacyUserId','profileVersion','issuer','subject'].every(k=>Object.hasOwn(input,k)))return fail();
      const {challengeId,legacyUserId,profileVersion,issuer,subject}=input;
      if(!hex64(challengeId)||!uuid(legacyUserId)||!hex64(profileVersion)||issuer!=='https://login.yandex.ru'||typeof subject!=='string'||!/^\d{1,40}$/.test(subject))return fail();
      try {
        return await sql.begin(async tx=>{
          const challenges=rows(await tx`SELECT user_id FROM fam_legacy_migration_challenges
            WHERE challenge_id = ${challengeId} AND user_id = ${legacyUserId} AND profile_version = ${profileVersion}
              AND issuer = ${issuer} AND subject = ${subject} AND consumed = false AND expires_at > CurrentUtcTimestamp();`);
          if(challenges.length!==1)return fail();
          const profiles=rows(await tx`SELECT user_id, school_id, role, active, first_name, last_name, class_name, city, avatar_url, profile_version,
            person_type, staff_position, staff_verification_status, link_eligible
            FROM fam_legacy_migration_profiles WHERE user_id = ${legacyUserId} AND profile_version = ${profileVersion}
              AND active = true;`);
          if(profiles.length!==1)return fail();
          const p=profiles[0];
          const prepared=mapLegacyProfileForMigration({id:p.user_id,school_id:p.school_id,role:p.role,active:p.active,
            first_name:p.first_name??null,last_name:p.last_name??null,class_name:p.class_name??null,city:p.city??null,
            avatar_url:p.avatar_url??null,person_type:p.person_type,staff_position:p.staff_position??null,staff_verification_status:p.staff_verification_status},{schoolIds:[p.school_id]});
          // The stored version is not evidence that the staged columns still match it.
          // Recompute the canonical digest inside the same transaction.
          if(!prepared.ok||legacyProfileStageDigest(prepared.profile,{linkEligible:p.link_eligible})!==profileVersion||
             p.user_id!==legacyUserId||p.active!==true||p.link_eligible!==true)return fail();
          // Revalidate the independent, target-bound approval inside the same
          // transaction that creates the identity and consumes the challenge.
          const standard=ordinary(p);
          if(!standard&&!await reviewed(tx,p,issuer,subject))return fail();
          // The school catalog must be imported and sealed before any legacy
          // account can become active in the target.
          const seal=rows(await tx`SELECT school_id FROM fam_school_bootstrap_seals WHERE school_id = ${p.school_id} LIMIT 2;`);
          if(seal.length!==1||seal[0].school_id!==p.school_id)return fail();
          // A seal alone cannot establish that its school still exists.
          const schools=rows(await tx`SELECT id FROM fam_schools WHERE id = ${p.school_id} LIMIT 2;`);
          if(schools.length!==1||schools[0].id!==p.school_id)return fail();
          if(rows(await tx`SELECT user_id FROM fam_user_profiles WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`).length||
             rows(await tx`SELECT user_id FROM fam_user_profiles WHERE user_id = ${legacyUserId} LIMIT 1;`).length||
             rows(await tx`SELECT user_id FROM fam_legacy_migration_links WHERE user_id = ${legacyUserId} LIMIT 1;`).length||
             rows(await tx`SELECT request_id FROM fam_profile_requests WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1;`).length||
             rows(await tx`SELECT user_id FROM fam_account_deletion_jobs WHERE user_id = ${legacyUserId} LIMIT 1;`).length||
             rows(await tx`SELECT request_id FROM fam_account_deletion_requests WHERE target_id = ${legacyUserId} AND status IN ('pending', 'processing') LIMIT 1;`).length||
             rows(await tx`SELECT request_id FROM fam_account_deletion_open WHERE target_id = ${legacyUserId} LIMIT 1;`).length||
             rows(await tx`SELECT target_id FROM fam_account_suspension_open WHERE target_id = ${legacyUserId} LIMIT 1;`).length)return fail();
          // INSERT (not UPSERT) protects existing provider keys. Copy from staged columns
          // to retain nullable fields and the original user UUID exactly.
          await tx`INSERT INTO fam_user_profiles
            SELECT ${issuer} AS issuer, ${subject} AS subject, user_id, school_id, role, active,
              first_name, last_name, class_name, city, avatar_url, person_type, staff_position, staff_verification_status
            FROM fam_legacy_migration_profiles WHERE user_id = ${legacyUserId} AND profile_version = ${profileVersion}
              AND active = true;`;
          await tx`INSERT INTO fam_legacy_migration_links (user_id, challenge_id, issuer, subject, profile_version, created_at)
            VALUES (${legacyUserId}, ${challengeId}, ${issuer}, ${subject}, ${profileVersion}, CurrentUtcTimestamp());`;
          if(!standard) {
            await tx`UPDATE fam_legacy_migration_authority_receipts SET consumed = true
              WHERE user_id = ${legacyUserId} AND profile_version = ${profileVersion}
                AND issuer = ${issuer} AND subject = ${subject} AND consumed = false;`;
            const used=rows(await tx`SELECT consumed FROM fam_legacy_migration_authority_receipts
              WHERE user_id = ${legacyUserId} AND profile_version = ${profileVersion}
                AND issuer = ${issuer} AND subject = ${subject};`);
            if(used.length!==1||used[0].consumed!==true)throw Error('authority consumption failed');
          }
          await tx`UPDATE fam_legacy_migration_profiles SET ready = false WHERE user_id = ${legacyUserId} AND profile_version = ${profileVersion};`;
          await tx`UPDATE fam_legacy_migration_challenges SET consumed = true WHERE challenge_id = ${challengeId} AND consumed = false AND expires_at > CurrentUtcTimestamp();`;
          const done=rows(await tx`SELECT consumed FROM fam_legacy_migration_challenges WHERE challenge_id = ${challengeId};`);
          const inserted=rows(await tx`SELECT user_id FROM fam_user_profiles WHERE issuer = ${issuer} AND subject = ${subject};`);
          if(done.length!==1||done[0].consumed!==true||inserted.length!==1||inserted[0].user_id!==legacyUserId)throw Error('link postcondition failed');
          return {ok:true,code:'LINKED'};
        });
      }catch{return fail();}
    }
  });
}
