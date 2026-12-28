// Read-only operator check. A pass covers bucket ACL and policy only, not IAM,
// object ACLs, data residency, billing, or actual application read/write access.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const require = createRequire(new URL('../app/backend/package.json', import.meta.url));
const { S3Client, GetBucketAclCommand, GetBucketPolicyCommand } = require('@aws-sdk/client-s3');

export function assessPrivateBucket(acl, policy) {
  const owner=acl?.Owner?.ID, grants=acl?.Grants;
  if (typeof owner!=='string' || !owner || !Array.isArray(grants) || !grants.length
      || grants.some(g=>g?.Permission!=='FULL_CONTROL' || g?.Grantee?.Type!=='CanonicalUser' || g.Grantee.ID!==owner))
    return {ok:false,code:'BUCKET_ACL_NOT_OWNER_ONLY'};
  if (policy !== null) {
    let parsed;
    try { parsed=JSON.parse(policy); } catch { return {ok:false,code:'BUCKET_POLICY_UNREADABLE'}; }
    const statements=parsed?.Statement;
    // Private IAM permissions are evaluated separately. Accept only deny-only
    // bucket policies here, so no policy grant can accidentally expose objects.
    if (!Array.isArray(statements) || !statements.length || statements.some(s=>s?.Effect!=='Deny'))
      return {ok:false,code:'BUCKET_POLICY_REVIEW_REQUIRED'};
  }
  return {ok:true,code:'BUCKET_ACL_AND_POLICY_REVIEWED',
    scope:'bucket_acl_and_deny_only_policy',iam_and_object_acls_verified:false};
}

export async function auditPrivateBucket(send, bucket) {
  if(typeof send!=='function'||typeof bucket!=='string'||!bucket) return {ok:false,code:'INVALID_BUCKET_CONFIGURATION'};
  try {
    const acl=await send(new GetBucketAclCommand({Bucket:bucket}));
    let policy=null;
    try {
      const result=await send(new GetBucketPolicyCommand({Bucket:bucket}));
      if(typeof result?.Policy!=='string') return {ok:false,code:'BUCKET_POLICY_UNREADABLE'};
      policy=result.Policy;
    } catch (error) {
      if(error?.name!=='NoSuchBucketPolicy' && error?.Code!=='NoSuchBucketPolicy')
        return {ok:false,code:'BUCKET_POLICY_READ_FAILED'};
    }
    return assessPrivateBucket(acl,policy);
  } catch { return {ok:false,code:'BUCKET_ACL_READ_FAILED'}; }
}

if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  let client;
  try {
    const endpoint=new URL(process.env.FAM_RU_S3_ENDPOINT);
    if(endpoint.protocol!=='https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || !process.env.FAM_RU_S3_BUCKET || !process.env.FAM_RU_S3_ACCESS_KEY_ID || !process.env.FAM_RU_S3_SECRET_ACCESS_KEY) throw Error();
    client=new S3Client({endpoint:endpoint.origin,region:process.env.FAM_RU_S3_REGION||'ru-central1',forcePathStyle:true,
      credentials:{accessKeyId:process.env.FAM_RU_S3_ACCESS_KEY_ID,secretAccessKey:process.env.FAM_RU_S3_SECRET_ACCESS_KEY}});
    const result=await auditPrivateBucket(command=>client.send(command,{abortSignal:AbortSignal.timeout(5000)}),process.env.FAM_RU_S3_BUCKET);
    console.log(JSON.stringify(result)); if(!result.ok) process.exitCode=2;
  } catch { console.error('INVALID_BUCKET_CONFIGURATION'); process.exitCode=2; }
  finally { client?.destroy(); }
}
