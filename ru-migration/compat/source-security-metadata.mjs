import {createHash} from 'node:crypto';
import {statementDigest,verifyCutoverAttestation} from './cutover-attestation.mjs';

const tables="c.relkind IN ('r','p')";
const tableScope="(n.nspname IN ('public','private') OR (n.nspname='auth' AND c.relname='users'))";
const functionScope="n.nspname IN ('public','private','auth')";
const schemaScope="n.nspname IN ('public','private','auth')";
const name="n.nspname || '.' || c.relname";
const queries={
  constraints:`SELECT ${name} || '.' || k.conname AS name, pg_get_constraintdef(k.oid,true) AS definition
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE ${tableScope} AND ${tables} ORDER BY 1 LIMIT 10001`,
  triggers:`SELECT ${name} || '.' || t.tgname AS name, pg_get_triggerdef(t.oid,true) || ' enabled=' || t.tgenabled::text AS definition
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE ${tableScope} AND ${tables} AND NOT t.tgisinternal ORDER BY 1 LIMIT 10001`,
  policies:`SELECT ${name} || '.' || p.polname AS name, jsonb_build_array(p.polcmd,p.polpermissive,
      ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC' ELSE pg_get_userbyid(r) END FROM unnest(p.polroles) r ORDER BY 1),
      pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid))::text AS definition
    FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE ${tableScope} AND ${tables} ORDER BY 1 LIMIT 10001`,
  functions:`SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS name,
      jsonb_build_array(pg_get_functiondef(p.oid),pg_get_userbyid(p.proowner))::text AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE ${functionScope} AND p.prokind IN ('f','p','w') ORDER BY 1 LIMIT 10001`,
  columns:`SELECT ${name} || '.' || a.attname AS name,
      jsonb_build_array(a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid),
        pg_catalog.format_type(a.atttypid,a.atttypmod),
        CASE WHEN a.attcollation=0 THEN NULL ELSE a.attcollation::regcollation::text END,
        a.attnum)::text AS definition
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE ${tableScope} AND ${tables} AND a.attnum>0 AND NOT a.attisdropped ORDER BY 1 LIMIT 10001`,
  indexes:`SELECT n.nspname || '.' || i.relname AS name,
      jsonb_build_array(pg_get_indexdef(i.oid),x.indisvalid,x.indisready)::text AS definition
    FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_class i ON i.oid=x.indexrelid WHERE ${tableScope} AND ${tables} ORDER BY 1 LIMIT 10001`,
  access:`SELECT ${name} || '.' || CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
      || '.' || a.privilege_type || '.' || pg_get_userbyid(a.grantor) AS name,
      jsonb_build_array(a.is_grantable,pg_get_userbyid(c.relowner),c.relrowsecurity,c.relforcerowsecurity)::text AS definition
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
    WHERE ${tableScope} AND ${tables} ORDER BY 1 LIMIT 10001`,
  column_access:`SELECT ${name} || '.' || col.attname || '.' || CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
      || '.' || a.privilege_type || '.' || pg_get_userbyid(a.grantor) AS name,a.is_grantable::text AS definition
    FROM pg_attribute col JOIN pg_class c ON c.oid=col.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN LATERAL aclexplode(col.attacl) a
    WHERE ${tableScope} AND ${tables} AND col.attnum>0 AND NOT col.attisdropped ORDER BY 1 LIMIT 10001`,
  schema_access:`SELECT n.nspname || '.' || CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
      || '.' || a.privilege_type || '.' || pg_get_userbyid(a.grantor) AS name,
      jsonb_build_array(a.is_grantable,pg_get_userbyid(n.nspowner))::text AS definition
    FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
    WHERE ${schemaScope} ORDER BY 1 LIMIT 10001`,
  function_access:`SELECT n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ').'
      || CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || '.' || a.privilege_type
      || '.' || pg_get_userbyid(a.grantor) AS name,a.is_grantable::text AS definition
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    WHERE ${functionScope} AND p.prokind IN ('f','p','w') ORDER BY 1 LIMIT 10001`,
};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=code=>({ok:false,code,live_import_authorized:false});

// Only metadata is read. Definitions can contain sensitive literals, so they
// never leave this function. Returned hashes are for independent review.
export async function inspectSourceSecurityMetadata(pool){
  let client,begun=false,stage='connection';
  try{
    client=await pool.connect();
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');begun=true;
    await client.query("SET LOCAL search_path = pg_catalog");
    const categories={};
    for(const [category,sql] of Object.entries(queries)){
      stage=category;
      const result=await client.query(sql);
      if(!Array.isArray(result?.rows)||result.rows.length>10000)throw Error('metadata limit');
      const entries=result.rows.map(row=>{
        if(typeof row.name!=='string'||!row.name||typeof row.definition!=='string')throw Error('invalid metadata');
        return [row.name,hash([row.name,row.definition])];
      });
      if(new Set(entries.map(([name])=>name)).size!==entries.length)throw Error('duplicate metadata');
      entries.sort(([a],[b])=>a<b?-1:a>b?1:0);
      categories[category]=entries;
    }
    await client.query('COMMIT');begun=false;
    return {ok:true,code:'SOURCE_SECURITY_METADATA_INSPECTED',categories,
      digest:hash(['fam-ru-source-security-v2',categories]),live_import_authorized:false};
  }catch(error){return {...fail('SOURCE_SECURITY_METADATA_READ_FAILED'),category:stage,
    sqlstate:typeof error?.code==='string'&&/^[0-9A-Z]{5}$/.test(error.code)?error.code:null};}
  finally{if(begun)try{await client.query('ROLLBACK');}catch{};try{client?.release();}catch{}}
}

// The caller supplies trust separately from the review. A digest alone cannot
// establish the reviewer's identity or authorize reading application rows.
export async function verifySourceSecurityReview(pool,review,verification){
  const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  if(!review||typeof review!=='object'||Array.isArray(review)
    ||Object.keys(review).length!==4||!['decision','digest','release_sha256','reviewed_at'].every(k=>Object.hasOwn(review,k))
    ||review.decision!=='approved'||!hex(review.digest)||!hex(review.release_sha256)
    ||typeof review.reviewed_at!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(review.reviewed_at)
    ||review.release_sha256!==verification?.release_sha256)
    return fail('SOURCE_SECURITY_REVIEW_REQUIRED');
  const signature=verifyCutoverAttestation({purpose:'source_schema_security',role:'security_reviewer',
    release_sha256:review.release_sha256,statement_sha256:statementDigest(review),
    observed_at:review.reviewed_at},verification);
  if(!signature.ok||typeof review.reviewed_at!=='string')return fail('SOURCE_SECURITY_REVIEW_UNVERIFIED');
  const current=await inspectSourceSecurityMetadata(pool);
  if(!current.ok)return current;
  if(current.digest!==review.digest)return fail('SOURCE_SECURITY_REVIEW_MISMATCH');
  return {ok:true,code:'SOURCE_SECURITY_REVIEW_MATCHED',digest:current.digest,live_import_authorized:false};
}
