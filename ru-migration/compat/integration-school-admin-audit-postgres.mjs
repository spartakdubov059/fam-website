import assert from 'node:assert/strict';
import pg from 'pg';
import { createPostgresSafetyIncidentReader, exportLegacySafetyIncidents, safetyIncidentReviewDigest } from './safety-incident-source-export.mjs';
import { createPostgresSchoolAdminAuditReader, exportLegacySchoolAdminAudit } from './school-admin-audit-source-export.mjs';

if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,database:'synthetic_famru'};
const admin=new pg.Pool({...base,user:'postgres',password:'synthetic-local-only'});
const reader=new pg.Pool({...base,user:'synthetic_audit_reader',password:'synthetic-audit-only'});
const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',target='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const event='cccccccc-cccc-4ccc-8ccc-cccccccccccc',request='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const school='synthetic-school-audit',linkedProfiles=[{user_id:actor,school_id:school},{user_id:target,school_id:school}];
try {
  await admin.query(`CREATE TABLE public.profiles(id uuid PRIMARY KEY,school_id text,email text);
    CREATE TABLE public.council_admin_audit(id uuid PRIMARY KEY,school_id text,actor_id uuid,target_id uuid,
      action text,details jsonb,created_at timestamptz);
    CREATE ROLE synthetic_audit_reader LOGIN PASSWORD 'synthetic-audit-only';
    GRANT SELECT(id,school_id) ON public.profiles TO synthetic_audit_reader;
    GRANT SELECT ON public.council_admin_audit TO synthetic_audit_reader;`);
  await admin.query('INSERT INTO public.profiles VALUES($1,$3,$4),($2,$3,$4)',[actor,target,school,'synthetic@example.invalid']);
  const details={assigned_role:'council_member',requested_role:'synthetic private label',request_id:request};
  await admin.query('INSERT INTO public.council_admin_audit VALUES($1,$2,$3,$4,$5,$6,$7)',
    [event,school,actor,target,'role_granted',JSON.stringify(details),'2026-11-20T10:00:00.123456Z']);
  await assert.rejects(reader.query('SELECT email FROM public.profiles'));
  await assert.rejects(reader.query('UPDATE public.council_admin_audit SET action=NULL'));
  const snapshotReader=createPostgresSchoolAdminAuditReader(reader);
  const snapshot=await snapshotReader.readSnapshot({pageSize:1});
  assert.equal(snapshot.ok,true,JSON.stringify(snapshot));
  assert.equal(snapshot.rows[0].details.requested_role,'validated-role-label');
  const result=await exportLegacySchoolAdminAudit({snapshotReader,linkedProfiles,pageSize:1});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.mapping.rows[0].created_at,'2026-11-20T10:00:00.123456Z');
  assert.ok(!JSON.stringify(result).includes('synthetic private label'));
  assert.equal((await exportLegacySchoolAdminAudit({snapshotReader,linkedProfiles:[]})).ok,false);
  await admin.query("UPDATE public.council_admin_audit SET details=details || '{\"unexpected\":\"private\"}'::jsonb WHERE id=$1",[event]);
  assert.equal((await exportLegacySchoolAdminAudit({snapshotReader,linkedProfiles})).code,'INVALID_SCHOOL_ADMIN_AUDIT_DETAILS');
  await admin.query(`CREATE TABLE public.fam_safety_incidents(id uuid PRIMARY KEY,school_id text,pair_fingerprint text,
    source_kind text,category text,severity text,created_at timestamptz,reviewed_at timestamptz,reviewed_by uuid,
    actor_id uuid,target_id uuid,source_origin text,evidence_excerpt text);
    GRANT SELECT ON public.fam_safety_incidents TO synthetic_audit_reader;`);
  const safetyId='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  await admin.query('INSERT INTO public.fam_safety_incidents VALUES($1,$2,$3,$4,$5,$6,$7,NULL,NULL,$8,$9,$10,$11)',
    [safetyId,school,'a'.repeat(64),'message','targeted_harassment','medium','2026-11-20T10:00:00.123456Z',
      actor,target,'fam.example.invalid','Synthetic excerpt']);
  const safetyReader=createPostgresSafetyIncidentReader(reader);
  const safetySnapshot=await safetyReader.readSnapshot({pageSize:1});
  assert.equal(safetySnapshot.ok,true);
  const safetyConfig={snapshotReader:safetyReader,linkedProfiles,nowMs:Date.parse('2026-12-16T00:00:00Z'),
    decisions:[{id:safetyId,sha256:safetyIncidentReviewDigest(safetySnapshot.rows[0]),decision:'retain_minimized'}]};
  const safety=await exportLegacySafetyIncidents(safetyConfig);
  assert.equal(safety.ok,true,JSON.stringify(safety));
  await admin.query("UPDATE public.fam_safety_incidents SET severity='high' WHERE id=$1",[safetyId]);
  assert.equal((await exportLegacySafetyIncidents(safetyConfig)).code,'SAFETY_REVIEW_REQUIRED');
  console.log('POSTGRES_SAFETY_SOURCE_PASS: reviewed digest, linked identities and changed-row refusal');
  console.log('POSTGRES_SCHOOL_ADMIN_AUDIT_PASS: restricted projection, microseconds, identity and unexpected fields');
} finally { await reader.end(); await admin.end(); }
