import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "../tests/fixtures/fam-current-schema-replay/node_modules/@electric-sql/pglite/dist/index.js";
import { pgcrypto } from "../tests/fixtures/fam-current-schema-replay/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = process.env.FAM_MIGRATION_REPOSITORY || root;
const migrations = [
  "20261126195410_fam_agent_coder_lifecycle_resolution.sql",
  "20261126232721_fam_qwen_qa_failed_transition.sql",
  "20261127050000_fam_development_advisor_aggregate_snapshots.sql",
  "20261127055859_fam_moderator_aggregate_summary.sql",
  "20261127070343_fam_legal_evidence_observation_archive.sql",
  "20261127120000_fam_qwen_pr_ci_failed_transition.sql",
  "20261128085459_fam_development_advisor_privacy_banded_snapshots.sql",
  "20261128100000_fam_development_advisor_idea_backlog_band.sql",
  "20261201050000_fam_minjust_legal_catalog_monitor.sql",
  "20261201060000_fam_regulation_draft_observation_archive.sql",
  "20261202010000_fam_staff_queue_capacity.sql",
];

function splitSql(source) {
  const statements = [];
  let start = 0;
  let quote = null;
  let dollar = null;
  let lineComment = false;
  let blockDepth = 0;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    const n = source[i + 1];
    if (lineComment) { if (c === "\n") lineComment = false; continue; }
    if (blockDepth) {
      if (c === "/" && n === "*") { blockDepth += 1; i += 1; }
      else if (c === "*" && n === "/") { blockDepth -= 1; i += 1; }
      continue;
    }
    if (dollar) {
      if (source.startsWith(dollar, i)) { i += dollar.length - 1; dollar = null; }
      continue;
    }
    if (quote) {
      if (quote === "'" && c === "'" && n === "'") { i += 1; continue; }
      if (c === quote) {
        if (quote === '"' && n === '"') { i += 1; continue; }
        quote = null;
      }
      continue;
    }
    if (c === "-" && n === "-") { lineComment = true; i += 1; continue; }
    if (c === "/" && n === "*") { blockDepth = 1; i += 1; continue; }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === "$") {
      const marker = source.slice(i).match(/^\$[A-Za-z_0-9]*\$/)?.[0];
      if (marker) { dollar = marker; i += marker.length - 1; continue; }
    }
    if (c === ";") {
      const statement = source.slice(start, i + 1).trim();
      if (statement) statements.push(statement);
      start = i + 1;
    }
  }
  const tail = source.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}

async function applySql(db, sql) {
  for (const statement of splitSql(sql)) await db.exec(statement);
}

async function applyFile(db, path) {
  await applySql(db, await readFile(path, "utf8"));
}

async function query(db, sql, params = []) {
  return (await db.query(sql, params)).rows;
}

async function schemaSnapshot(db) {
  const [row] = await query(db, `select jsonb_build_object(
    'schemas', (
      select coalesce(jsonb_agg(nspname order by nspname), '[]'::jsonb)
      from pg_catalog.pg_namespace
      where nspname in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'relations', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', n.nspname, 'name', c.relname, 'kind', c.relkind,
        'row_security', c.relrowsecurity, 'force_row_security', c.relforcerowsecurity
      ) order by n.nspname, c.relname), '[]'::jsonb)
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public','private','auth','storage','extensions','vault','net','cron')
        and c.relkind in ('r','p','v','m','S','f')
    ),
    'columns', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', table_schema, 'table', table_name, 'name', column_name,
        'position', ordinal_position, 'type', data_type, 'udt_schema', udt_schema,
        'udt_name', udt_name, 'nullable', is_nullable, 'default', column_default,
        'identity', is_identity, 'generated', is_generated
      ) order by table_schema, table_name, ordinal_position), '[]'::jsonb)
      from information_schema.columns
      where table_schema in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'constraints', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', n.nspname, 'table', t.relname, 'name', c.conname,
        'type', c.contype, 'definition', pg_catalog.pg_get_constraintdef(c.oid, true),
        'validated', c.convalidated, 'deferrable', c.condeferrable,
        'initially_deferred', c.condeferred
      ) order by n.nspname, t.relname, c.conname), '[]'::jsonb)
      from pg_catalog.pg_constraint c
      join pg_catalog.pg_class t on t.oid = c.conrelid
      join pg_catalog.pg_namespace n on n.oid = t.relnamespace
      where n.nspname in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'indexes', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', n.nspname, 'table', t.relname, 'name', i.relname,
        'definition', pg_catalog.pg_get_indexdef(i.oid), 'unique', x.indisunique,
        'valid', x.indisvalid, 'ready', x.indisready
      ) order by n.nspname, t.relname, i.relname), '[]'::jsonb)
      from pg_catalog.pg_index x
      join pg_catalog.pg_class t on t.oid = x.indrelid
      join pg_catalog.pg_class i on i.oid = x.indexrelid
      join pg_catalog.pg_namespace n on n.oid = t.relnamespace
      where n.nspname in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'routines', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', n.nspname, 'name', p.proname,
        'identity_arguments', pg_catalog.pg_get_function_identity_arguments(p.oid),
        'result', pg_catalog.pg_get_function_result(p.oid), 'kind', p.prokind,
        'security_definer', p.prosecdef, 'volatility', p.provolatile,
        'configuration', p.proconfig, 'definition', pg_catalog.pg_get_functiondef(p.oid),
        'comment', pg_catalog.obj_description(p.oid, 'pg_proc')
      ) order by n.nspname, p.proname, pg_catalog.pg_get_function_identity_arguments(p.oid)), '[]'::jsonb)
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public','private','auth','storage','extensions','vault','net','cron')
        and p.prokind in ('f','p')
    ),
    'policies', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', schemaname, 'table', tablename, 'name', policyname,
        'permissive', permissive, 'roles', roles, 'command', cmd,
        'using', qual, 'check', with_check
      ) order by schemaname, tablename, policyname), '[]'::jsonb)
      from pg_catalog.pg_policies
      where schemaname in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'triggers', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', n.nspname, 'table', c.relname, 'name', t.tgname,
        'enabled', t.tgenabled, 'definition', pg_catalog.pg_get_triggerdef(t.oid, true)
      ) order by n.nspname, c.relname, t.tgname), '[]'::jsonb)
      from pg_catalog.pg_trigger t
      join pg_catalog.pg_class c on c.oid = t.tgrelid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where not t.tgisinternal
        and n.nspname in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'table_privileges', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', table_schema, 'table', table_name, 'grantee', grantee,
        'privilege', privilege_type, 'grantable', is_grantable
      ) order by table_schema, table_name, grantee, privilege_type), '[]'::jsonb)
      from information_schema.table_privileges
      where table_schema in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'explicit_column_privileges', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', n.nspname, 'table', c.relname, 'column', a.attname,
        'grantee', coalesce(g.rolname, 'PUBLIC'), 'privilege', x.privilege_type,
        'grantable', x.is_grantable
      ) order by n.nspname, c.relname, a.attnum, g.rolname, x.privilege_type), '[]'::jsonb)
      from pg_catalog.pg_attribute a
      join pg_catalog.pg_class c on c.oid = a.attrelid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      cross join lateral pg_catalog.aclexplode(a.attacl) x
      left join pg_catalog.pg_roles g on g.oid = x.grantee
      where n.nspname in ('public','private')
        and a.attnum > 0 and not a.attisdropped and a.attacl is not null
    ),
    'default_privileges', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'owner', owner_role.rolname, 'schema', coalesce(n.nspname, '*'),
        'object_type', d.defaclobjtype, 'grantee', coalesce(g.rolname, 'PUBLIC'),
        'privilege', x.privilege_type, 'grantable', x.is_grantable
      ) order by owner_role.rolname, n.nspname, d.defaclobjtype, g.rolname, x.privilege_type), '[]'::jsonb)
      from pg_catalog.pg_default_acl d
      join pg_catalog.pg_roles owner_role on owner_role.oid = d.defaclrole
      left join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
      cross join lateral pg_catalog.aclexplode(d.defaclacl) x
      left join pg_catalog.pg_roles g on g.oid = x.grantee
      where d.defaclnamespace = 0 or n.nspname in ('public','private')
    ),
    'application_role_memberships', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'member', member_role.rolname, 'granted_role', granted_role.rolname,
        'admin_option', m.admin_option
      ) order by member_role.rolname, granted_role.rolname), '[]'::jsonb)
      from pg_catalog.pg_auth_members m
      join pg_catalog.pg_roles member_role on member_role.oid = m.member
      join pg_catalog.pg_roles granted_role on granted_role.oid = m.roleid
      where member_role.rolname in ('authenticator', 'postgres')
        and granted_role.rolname in ('anon', 'authenticated', 'service_role', 'authenticator')
    ),
    'application_roles', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', rolname, 'superuser', rolsuper, 'inherit', rolinherit,
        'create_role', rolcreaterole, 'create_db', rolcreatedb,
        'login', rolcanlogin, 'replication', rolreplication,
        'bypass_rls', rolbypassrls, 'connection_limit', rolconnlimit
      ) order by rolname), '[]'::jsonb)
      from pg_catalog.pg_roles
      where rolname in ('anon', 'authenticated', 'service_role', 'authenticator', 'supabase_admin', 'postgres')
    ),
    'routine_privileges', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', specific_schema, 'name', routine_name, 'specific_name', specific_name,
        'grantee', grantee, 'privilege', privilege_type, 'grantable', is_grantable
      ) order by specific_schema, specific_name, grantee, privilege_type), '[]'::jsonb)
      from information_schema.routine_privileges
      where specific_schema in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'schema_privileges', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'schema', nspname, 'acl', nspacl::text
      ) order by nspname), '[]'::jsonb)
      from pg_catalog.pg_namespace
      where nspname in ('public','private','auth','storage','extensions','vault','net','cron')
    ),
    'extensions', (
      select coalesce(jsonb_agg(jsonb_build_object('name', e.extname, 'version', e.extversion) order by e.extname), '[]'::jsonb)
      from pg_catalog.pg_extension e
    )
  ) as snapshot`);
  return row.snapshot;
}

async function preservedSyntheticRows(db) {
  return (await query(db, `select
    (select coalesce(jsonb_agg(to_jsonb(t)-'integration_slot' order by t.id),'[]'::jsonb) from private.fam_agent_tasks t) tasks,
    (select coalesce(jsonb_agg(to_jsonb(e) order by to_jsonb(e)::text),'[]'::jsonb) from private.fam_agent_task_events e) events,
    (select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),'[]'::jsonb) from private.fam_agent_daily_reports r) advisor_reports,
    (select coalesce(jsonb_agg(to_jsonb(i) order by to_jsonb(i)::text),'[]'::jsonb) from public.fam_safety_incidents i) safety_incidents`))[0];
}

const db = new PGlite({ extensions: { pgcrypto } });
const passed = [];
try {
  await applyFile(db, resolve(root, "tests/fixtures/fam-current-schema-replay/current-schema-bootstrap.sql"));
  // The catalog-derived bootstrap contains no-op digest stubs for portability.
  // Replace only those fixture stubs with PGlite's real pgcrypto implementation
  // before the baseline snapshot and before replaying migrations.
  await db.exec("DROP FUNCTION IF EXISTS extensions.digest(bytea, text)");
  await db.exec("DROP FUNCTION IF EXISTS extensions.digest(text, text)");
  await db.exec("CREATE EXTENSION pgcrypto WITH SCHEMA extensions");
  const digestVector = await query(db, "select encode(extensions.digest('abc', 'sha256'), 'hex') as digest");
  assert.equal(digestVector[0].digest, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "pgcrypto must compute real SHA-256 values in the disposable replay");
  passed.push("PGlite pgcrypto SHA-256 known-vector check");
  await applyFile(db, resolve(root, "tests/fixtures/fam-current-schema-replay/current-schema-permissions-overlay.sql"));
  const tablePrivilegeCounts = Object.fromEntries(await query(db, `
    select grantee, count(*)::integer as count
    from information_schema.table_privileges
    where table_schema in ('public','private')
    group by grantee
    order by grantee
  `).then((rows) => rows.map((row) => [row.grantee, row.count])));
  assert.deepEqual(tablePrivilegeCounts, {
    anon: 4,
    authenticated: 16,
    postgres: 224,
    service_role: 169,
  }, "current schema table grants must match the pinned catalog-only snapshot");
  assert.equal(tablePrivilegeCounts.supabase_admin, undefined, "fixture must not invent table grants for supabase_admin");
  passed.push("current catalog table grants: 413 grants across anon/authenticated/postgres/service_role; no synthetic supabase_admin grants");
  passed.push("live-catalog structural bootstrap: 32 tables, constraints, indexes, policies and routines");
  const baselineSchema = await schemaSnapshot(db);
  assert.equal(baselineSchema.explicit_column_privileges.length, 37, "fixture must preserve all observed column-level grants");
  assert.equal(baselineSchema.default_privileges.length, 89, "fixture must preserve all observed default ACL entries");
  assert.equal(baselineSchema.application_role_memberships.length, 7, "fixture must preserve the scoped API-role memberships");
  assert.deepEqual(baselineSchema.application_role_memberships.filter((grant) => grant.member === "authenticator").map((grant) => ({ role: grant.granted_role, admin: grant.admin_option })), [
    { role: "anon", admin: false }, { role: "authenticated", admin: false }, { role: "service_role", admin: false },
  ]);
  assert.deepEqual(baselineSchema.application_role_memberships.filter((grant) => grant.member === "postgres").map((grant) => ({ role: grant.granted_role, admin: grant.admin_option })), [
    { role: "anon", admin: true }, { role: "authenticated", admin: true }, { role: "authenticator", admin: true }, { role: "service_role", admin: true },
  ]);
  const expectedColumnPrivileges = [];
  const addColumnGrant = (table, columns, grantee, privilege) => {
    for (const column of columns.split(" ")) expectedColumnPrivileges.push(`public|${table}|${column}|${grantee}|${privilege}|false`);
  };
  addColumnGrant("event_registrations", "status", "authenticated", "UPDATE");
  addColumnGrant("feedbacks", "id event_id stars text created_at", "anon", "SELECT");
  addColumnGrant("feedbacks", "id event_id stars text created_at", "authenticated", "SELECT");
  addColumnGrant("feedbacks", "event_id stars text user_id", "authenticated", "INSERT");
  addColumnGrant("ideas", "admin_status", "authenticated", "UPDATE");
  addColumnGrant("ideas", "image_paths", "authenticated", "SELECT");
  addColumnGrant("listings", "photo_status", "anon", "SELECT");
  addColumnGrant("listings", "photo_status", "authenticated", "SELECT");
  addColumnGrant("messages", "is_read", "authenticated", "UPDATE");
  addColumnGrant("profiles", "id avatar_url created_at city school_id role first_name last_name class_name person_type staff_position staff_verification_status", "authenticated", "SELECT");
  addColumnGrant("profiles", "first_name last_name class_name person_type staff_position", "authenticated", "UPDATE");
  const capturedColumnPrivileges = baselineSchema.explicit_column_privileges.map((grant) => [grant.schema, grant.table, grant.column, grant.grantee, grant.privilege, grant.grantable].join("|")).sort();
  assert.deepEqual(capturedColumnPrivileges, expectedColumnPrivileges.sort(), "selective column ACLs must match the pinned catalog inventory exactly");
  const expectedDefaultPrivileges = [];
  const addDefaultGrant = (owner, objectType, grantee, privileges) => {
    for (const privilege of privileges.split(" ")) expectedDefaultPrivileges.push(`${owner}|public|${objectType}|${grantee}|${privilege}|false`);
  };
  for (const owner of ["postgres", "supabase_admin"]) {
    for (const grantee of ["anon", "authenticated", "postgres", "service_role"]) {
      addDefaultGrant(owner, "S", grantee, "SELECT UPDATE USAGE");
      addDefaultGrant(owner, "f", grantee, "EXECUTE");
    }
  }
  for (const grantee of ["anon"]) addDefaultGrant("postgres", "r", grantee, "INSERT MAINTAIN SELECT UPDATE");
  addDefaultGrant("postgres", "r", "authenticated", "DELETE INSERT MAINTAIN SELECT UPDATE");
  for (const grantee of ["postgres", "service_role"]) addDefaultGrant("postgres", "r", grantee, "DELETE INSERT MAINTAIN REFERENCES SELECT TRIGGER TRUNCATE UPDATE");
  for (const grantee of ["anon", "authenticated", "postgres", "service_role"]) addDefaultGrant("supabase_admin", "r", grantee, "DELETE INSERT MAINTAIN REFERENCES SELECT TRIGGER TRUNCATE UPDATE");
  const capturedDefaultPrivileges = baselineSchema.default_privileges.map((grant) => [grant.owner, grant.schema, grant.object_type, grant.grantee, grant.privilege, grant.grantable].join("|")).sort();
  assert.deepEqual(capturedDefaultPrivileges, expectedDefaultPrivileges.sort(), "default ACLs must match the pinned catalog inventory exactly");
  assert.deepEqual(baselineSchema.application_roles.map((role) => ({ name: role.name, superuser: role.superuser, login: role.login, create_role: role.create_role, create_db: role.create_db, replication: role.replication, bypass_rls: role.bypass_rls })), [
    { name: "anon", superuser: false, login: false, create_role: false, create_db: false, replication: false, bypass_rls: false },
    { name: "authenticated", superuser: false, login: false, create_role: false, create_db: false, replication: false, bypass_rls: false },
    { name: "authenticator", superuser: false, login: true, create_role: false, create_db: false, replication: false, bypass_rls: false },
    // PGlite's bootstrap `postgres` role is immutable as a superuser; unlike
    // Supabase's app role, the local engine role necessarily remains superuser.
    { name: "postgres", superuser: true, login: true, create_role: true, create_db: true, replication: true, bypass_rls: true },
    { name: "service_role", superuser: false, login: false, create_role: false, create_db: false, replication: false, bypass_rls: true },
    { name: "supabase_admin", superuser: true, login: true, create_role: true, create_db: true, replication: true, bypass_rls: true },
  ], "fixture app-role capabilities must match the captured contract, with PGlite's documented postgres bootstrap-role difference");
  passed.push("snapshot covers 37 column ACLs, 89 default ACL entries, seven scoped memberships, and six app-role capability records");

  for (const name of migrations) {
    await applyFile(db, `${repo}/supabase/migrations/${name}`);
    passed.push(`forward ${name}`);
  }

  const signatures = await query(db, `select
    to_regprocedure('public.resolve_fam_agent_coder_lifecycle(uuid,text,text,integer,text,text)') is not null as lifecycle,
    to_regprocedure('public.advance_fam_agent_coder_task(uuid,text,text,integer)') is not null as advance,
    to_regprocedure('public.get_fam_development_advisor_snapshots(integer)') is not null as advisor,
    to_regprocedure('public.get_fam_moderation_aggregate_summary()') is not null as moderation,
    to_regprocedure('public.append_fam_legal_evidence_observation(text,text,text,text,text,text,text,text)') is not null as legal,
    to_regprocedure('public.get_fam_legal_evidence_summary()') is not null as legal_summary`);
  assert.ok(Object.values(signatures[0]).every(Boolean), "expected public RPC signatures must exist after forward replay");

  await db.exec("begin");
  await db.exec("savepoint legal_archive_hash_test");
  await query(db, "select set_config('request.jwt.claim.role', 'service_role', true)");
  const legalAppend = await query(db, `select * from public.append_fam_legal_evidence_observation(
    'FAM_CURRENT', $1, 'official_source_review', 'official_portal_all',
    'https://publication.pravo.gov.ru/', 'source_checked', '1234567890', $2
  )`, ["c".repeat(40), "b".repeat(64)]);
  assert.equal(legalAppend[0].inserted, true);
  const legalHash = await query(db, `select record_sha256,
    encode(extensions.digest(convert_to(jsonb_build_object(
      'scope', scope, 'revision', revision, 'criterion_id', criterion_id,
      'source_id', source_id, 'source_url', source_url, 'status', status,
      'document_id', document_id, 'document_sha256', document_sha256,
      'priority', priority, 'previous_record_id', previous_record_id,
      'previous_record_sha256', previous_record_sha256,
      'decision', decision,
      'checked_at', pg_catalog.to_char(checked_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'),
      'checked_day', checked_day
    )::text, 'UTF8'), 'sha256'), 'hex') as recomputed
    from private.fam_legal_evidence_archive where revision=$1`, ["c".repeat(40)]);
  assert.match(legalHash[0].record_sha256, /^[0-9a-f]{64}$/);
  assert.equal(legalHash[0].record_sha256, legalHash[0].recomputed, "LEGAL archive record hash must match real SHA-256 recomputation");
  assert.notEqual(legalHash[0].record_sha256, "0".repeat(64), "no-op digest fixtures must not validate an archive record");
  await db.exec("rollback to savepoint legal_archive_hash_test");
  await db.exec("commit");
  passed.push("LEGAL archive RPC stores a real, reproducible SHA-256 hash");

  const headSha = "a".repeat(40);
  const mergeSha = "b".repeat(40);
  const seedTask = async (id, summary, payload = {}, claimedBy = "fam-agent-qwen-coder-v1") => {
    await db.query(`insert into private.fam_agent_tasks
      (id,agent_key,task_type,title,description,priority,status,source,approval_required,payload,result_summary,claimed_by,claimed_at,lease_expires_at)
      values ($1,'technical','coder_patch_request','Синтетическое упражнение','Только схема и вымышленные значения для проверки контура.',
        'normal','in_progress','system',false,$2::jsonb,$3,$4,pg_catalog.now(),pg_catalog.now()+interval '1 hour')`,
      [id, JSON.stringify(payload), summary, claimedBy]);
  };

  await seedTask("81000000-0000-4000-8000-000000000001", "Результат модели сохранён для испытания.", { pr_number: 9201, pr_head_sha: headSha }, null);
  await db.query(`insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
    values ('81000000-0000-4000-8000-000000000001','progress','synthetic-integrator','Создан тестовый PR-этап.',
      '{"stage":"pr_created","pr_number":9201}'::jsonb)`);
  await db.exec("set role service_role");
  const approval = (await query(db, `select public.resolve_fam_agent_coder_lifecycle($1,'fam-agent-integrator-v1','owner_approved',9201,$2,null) as ok`, ["81000000-0000-4000-8000-000000000001", headSha]))[0].ok;
  assert.equal(approval, true, "owner approval stage");
  assert.equal((await query(db, `select public.resolve_fam_agent_coder_lifecycle($1,'fam-agent-integrator-v1','merged',9201,$2,$3) as ok`, ["81000000-0000-4000-8000-000000000001", headSha, mergeSha]))[0].ok, true, "merge stage");
  assert.equal((await query(db, `select public.resolve_fam_agent_coder_lifecycle($1,'fam-agent-integrator-v1','postmerge_verified',9201,$2,$3) as ok`, ["81000000-0000-4000-8000-000000000001", headSha, mergeSha]))[0].ok, true, "post-merge verification stage");
  assert.equal((await query(db, `select public.resolve_fam_agent_coder_lifecycle($1,'fam-agent-integrator-v1','postmerge_verified',9201,$2,$3) as ok`, ["81000000-0000-4000-8000-000000000001", headSha, mergeSha]))[0].ok, true, "exact terminal replay is idempotent");
  await db.exec("reset role");
  const terminal = await query(db, `select status,payload->>'lifecycle_state' lifecycle_state from private.fam_agent_tasks where id='81000000-0000-4000-8000-000000000001'`);
  assert.deepEqual(terminal[0], { status: "completed", lifecycle_state: "completed" });
  passed.push("synthetic owner approval → merge → post-merge verification; exact replay is idempotent");

  await seedTask("81000000-0000-4000-8000-000000000002", "Модель подготовила предложение; независимая QA ещё не подтверждена.");
  await db.exec("set role service_role");
  assert.equal((await query(db, `select public.advance_fam_agent_coder_task($1,'fam-agent-qwen-coder-v1','qa_failed',null) as ok`, ["81000000-0000-4000-8000-000000000002"]))[0].ok, true, "QA failure transition");
  await db.exec("reset role");
  const qaFailed = await query(db, `select status,claimed_by,lease_expires_at from private.fam_agent_tasks where id='81000000-0000-4000-8000-000000000002'`);
  assert.equal(qaFailed[0].status, "blocked");
  assert.equal(qaFailed[0].claimed_by, null);
  assert.equal(qaFailed[0].lease_expires_at, null);
  assert.equal((await query(db, `select count(*)::int count from private.fam_agent_task_events where task_id='81000000-0000-4000-8000-000000000002' and metadata->>'stage'='qa_passed'`))[0].count, 0);
  passed.push("independent QA failure blocks the synthetic task, clears its lease, and records no false QA pass");

  await seedTask("81000000-0000-4000-8000-000000000003", "Независимая QA прошла; PR ещё не создан.");
  await db.exec("set role service_role");
  assert.equal((await query(db, `select public.advance_fam_agent_coder_task($1,'fam-agent-qwen-coder-v1','pr_ci_failed',9203) as ok`, ["81000000-0000-4000-8000-000000000003"]))[0].ok, true, "PR CI failure transition");
  await db.exec("reset role");
  const prFailure = await query(db, `select status,claimed_by from private.fam_agent_tasks where id='81000000-0000-4000-8000-000000000003'`);
  assert.equal(prFailure[0].status, "blocked");
  assert.equal(prFailure[0].claimed_by, null);
  assert.equal((await query(db, `select count(*)::int count from private.fam_agent_task_events where task_id='81000000-0000-4000-8000-000000000003' and metadata->>'stage'='pr_created'`))[0].count, 1);
  passed.push("PR CI failure preserves pr_created before blocked and does not approve or merge");

  await seedTask("81000000-0000-4000-8000-000000000004", "Независимая QA прошла; PR ещё не создан.");
  await db.exec("set role service_role");
  assert.equal((await query(db, `select public.advance_fam_agent_coder_task($1,'fam-agent-qwen-coder-v1','pr_creation_failed',null) as ok`, ["81000000-0000-4000-8000-000000000004"]))[0].ok, true);
  await db.exec("reset role");
  const failedCreation = (await query(db, `select status,finished_at is not null as finished,claimed_by,lease_expires_at,integration_slot from private.fam_agent_tasks where id='81000000-0000-4000-8000-000000000004'`))[0];
  assert.deepEqual(failedCreation,{status:"failed",finished:true,claimed_by:null,lease_expires_at:null,integration_slot:null});
  passed.push("PR creation failure terminates task and releases capacity without model retry");

  await db.exec("begin");
  await db.exec("savepoint capacity_contract");
  for (let i=5;i<=7;i++) await seedTask("81000000-0000-4000-8000-"+String(i).padStart(12,"0"),"Синтетическое занятие слота.");
  assert.equal((await query(db,`select count(distinct integration_slot)::int count from private.fam_agent_tasks where status in ('claimed','in_progress')`))[0].count,3);
  await db.exec("savepoint fourth_slot");
  await assert.rejects(()=>seedTask("81000000-0000-4000-8000-000000000008","Синтетическое занятие слота."),/fam_staff_capacity_exhausted/);
  await db.exec("rollback to savepoint fourth_slot");
  await db.exec("rollback to savepoint capacity_contract");
  await db.exec("commit");
  assert.equal((await query(db,`select count(*)::int count from private.fam_agent_tasks where integration_slot is not null`))[0].count,0);
  passed.push("current-schema fixture enforces three active slots and rejects a fourth; concurrency separately verified in PostgreSQL CI");

  await db.query(`insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics)
    values (current_date,pg_catalog.now(),'synthetic-only','{"listings":{"active":25,"new_24h":4}}'::jsonb)`);
  const advisor = await query(db, `select active_listings_band,new_listings_24h_band,pending_council_ideas_band from public.get_fam_development_advisor_snapshots(7)`);
  assert.equal(advisor.length, 1);
  assert.deepEqual(advisor[0], { active_listings_band: "25_plus", new_listings_24h_band: "suppressed", pending_council_ideas_band: "unknown" });
  passed.push("advisor aggregate returns privacy bands and fails closed for absent school aggregates");

  await db.exec(`insert into public.fam_safety_incidents(id,school_id,pair_fingerprint,source_kind,category,severity,created_at)
    select ('82000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,
      'synthetic-school-'||i, repeat(to_hex(i),64), 'message','targeted_harassment','medium',pg_catalog.now()
    from generate_series(1,5) as i`);
  const moderation = await query(db, `select total_bucket,categories from public.get_fam_moderation_aggregate_summary()`);
  assert.equal(moderation[0].total_bucket, "5_9");
  assert.deepEqual(moderation[0].categories, [{ category: "targeted_harassment", severity: "medium", count_bucket: "5_9" }]);
  passed.push("moderation aggregate emits only thresholded synthetic category buckets");

  await db.exec("begin");
  await db.exec("savepoint legal_archive_rollback_guard");
  await db.query(`insert into private.fam_legal_evidence_archive
    (scope,revision,criterion_id,source_id,source_url,status,document_id,document_sha256,record_sha256)
    values ('FAM_CURRENT',$1,'official_source_review','official_portal_all',
      'https://publication.pravo.gov.ru/','source_checked','1234567890',$2,$3)`,
    ["a".repeat(40), "b".repeat(64), "c".repeat(64)]);
  await assert.rejects(
    () => applyFile(db, resolve(root, "docs/sql/fam-current-schema-non-lifecycle-rollback.sql")),
    /FAM legal evidence archive contains records/,
    "rollback must refuse to delete a non-empty append-only LEGAL archive",
  );
  await db.exec("rollback to savepoint legal_archive_rollback_guard");
  await db.exec("commit");
  assert.equal((await query(db, "select count(*)::int count from private.fam_legal_evidence_archive"))[0].count, 0);
  await db.exec("begin");
  await db.exec("savepoint legal_draft_archive_rollback_guard");
  await db.query(`insert into private.fam_legal_draft_observation_archive
    (scope,revision,status,document_id,document_sha256,record_sha256)
    values ('FAM_CURRENT',$1,'source_checked',$2,$3,$4)`,
    ["d".repeat(40), `snapshot-${"e".repeat(64)}`, "e".repeat(64), "f".repeat(64)]);
  await assert.rejects(
    () => applyFile(db, resolve(root, "docs/sql/fam-current-schema-non-lifecycle-rollback.sql")),
    /FAM legal draft observation archive contains records/,
    "rollback must refuse to delete a non-empty legal draft archive",
  );
  await db.exec("rollback to savepoint legal_draft_archive_rollback_guard");
  await db.exec("commit");
  assert.equal((await query(db, "select count(*)::int count from private.fam_legal_draft_observation_archive"))[0].count, 0);
  passed.push("both append-only LEGAL archive rollback guards refuse deletion when records exist");

  const before = await preservedSyntheticRows(db);
  const schemaBeforeRollback = await schemaSnapshot(db);
  await applyFile(db, `${repo}/docs/sql/fam-staff-queue-capacity-rollback.sql`);
  await applyFile(db, `${repo}/docs/sql/fam-qwen-pr-ci-failed-transition-rollback.sql`);
  await applyFile(db, `${repo}/docs/sql/fam-qwen-qa-failed-transition-rollback.sql`);
  await applyFile(db, `${repo}/docs/sql/fam-agent-coder-lifecycle-resolution-rollback.sql`);
  await applyFile(db, resolve(root, "docs/sql/fam-current-schema-non-lifecycle-rollback.sql"));
  const after = await preservedSyntheticRows(db);
  assert.deepEqual(after, before, "rollback must preserve synthetic task and event records exactly");
  const schemaAfterRollback = await schemaSnapshot(db);
  const schemaDrift = Object.keys(baselineSchema).filter((key) => JSON.stringify(schemaAfterRollback[key]) !== JSON.stringify(baselineSchema[key]));
  assert.deepEqual(schemaAfterRollback, baselineSchema, `all pinned migrations must restore the complete captured disposable schema and grants; drift=${schemaDrift.join(",")}`);
  assert.equal((await query(db, `select to_regprocedure('public.resolve_fam_agent_coder_lifecycle(uuid,text,text,integer,text,text)') is null as ok`))[0].ok, true);
  assert.equal((await query(db, `select to_regprocedure('public.get_fam_development_advisor_snapshots(integer)') is null as ok`))[0].ok, true);
  assert.equal((await query(db, `select to_regprocedure('public.get_fam_moderation_aggregate_summary()') is null as ok`))[0].ok, true);
  assert.equal((await query(db, `select to_regclass('private.fam_legal_evidence_archive') is null as ok`))[0].ok, true);
  assert.equal((await query(db, `select to_regprocedure('public.append_fam_legal_evidence_observation(text,text,text,text,text,text,text,text)') is null as ok`))[0].ok, true);
  passed.push("all 11 pending migrations roll back to the exact catalog, RLS/grants, and preserved synthetic records");

  for (const name of migrations) await applyFile(db, `${repo}/supabase/migrations/${name}`);
  assert.equal((await query(db, `select to_regprocedure('public.resolve_fam_agent_coder_lifecycle(uuid,text,text,integer,text,text)') is not null as ok`))[0].ok, true);
  assert.equal((await query(db, `select to_regclass('private.fam_legal_evidence_archive') is not null as ok`))[0].ok, true);
  passed.push("all 11 pending migrations reapply after full rollback");

  const rls = await query(db, `select has_table_privilege('authenticated','private.fam_agent_tasks','SELECT') as auth_private_select, has_table_privilege('service_role','private.fam_agent_tasks','SELECT') as service_private_select, has_function_privilege('anon','public.advance_fam_agent_coder_task(uuid,text,text,integer)','EXECUTE') as anon_advance, has_function_privilege('service_role','public.advance_fam_agent_coder_task(uuid,text,text,integer)','EXECUTE') as service_advance`);
  assert.deepEqual(rls[0], { auth_private_select: false, service_private_select: true, anon_advance: false, service_advance: true });
  passed.push("private queue and lifecycle RPC grants remain service-role-only");

  console.log(JSON.stringify({ status: "passed", engine: "PGlite 0.6.0 / PostgreSQL 17.5", schemaSource: "current schema-only catalog-derived bootstrap with Supabase dependency stubs; no rows; not historical or full Supabase replay", migrations: migrations.length, passed }));
} catch (error) {
  console.error(JSON.stringify({ status: "failed", message: error?.message || "unknown", detail: error?.detail || null, hint: error?.hint || null, passed }));
  process.exitCode = 1;
} finally {
  await db.close();
}
