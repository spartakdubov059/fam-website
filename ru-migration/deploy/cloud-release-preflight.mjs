import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const services = Object.freeze({
  'cloud-functions': 'invocations_and_runtime', 'ydb-serverless': 'requests_and_storage',
  'object-storage': 'storage_operations_and_traffic', 'api-gateway': 'requests',
  postbox: 'outgoing_mail', 'cloud-logging': 'ingestion_and_retention',
});
const providerServices = Object.freeze({
  'yandex-cloud': services,
  'cloud-ru': Object.freeze({ 'container-apps': 'compute_and_runtime', 'object-storage': 'storage_operations_and_traffic',
    'managed-postgresql': 'database_compute_and_storage', 'load-balancer': 'runtime_and_traffic' }),
  'sourcecraft-sites': Object.freeze({ 'static-hosting': 'repository_visibility_and_hosting' }),
  onreza: Object.freeze({ functions: 'runtime_and_requests', 'managed-postgresql': 'database_compute_and_storage',
    'kv-storage': 'key_value_storage', 'preview-deploys': 'builds_and_storage' }),
  '67hosting': Object.freeze({ 'app-free': 'shared_runtime_hours_and_egress',
    'postgres-free': 'database_storage_and_connections', 'always-on': 'paid_runtime' }),
  local: Object.freeze({}),
});
const fields = ['schema_version','provider','environment','budget_rub','real_data','public_access','resources'];
const result = (code, blockers, localReady = false) => Object.freeze({ code, blockers: Object.freeze(blockers),
  local_preparation_allowed: localReady, cloud_deployment_authorized: false, resources_created: false });

// Offline review only. No credentials, SDK clients, deployment or billing calls.
export function assessCloudReleasePlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || Object.keys(plan).length !== fields.length
      || fields.some(key => !Object.hasOwn(plan, key)) || plan.schema_version !== 1
      || typeof plan.provider !== 'string' || !Object.hasOwn(providerServices, plan.provider) || !['staging','production'].includes(plan.environment)
      || !Number.isSafeInteger(plan.budget_rub) || typeof plan.real_data !== 'boolean'
      || typeof plan.public_access !== 'boolean' || !Array.isArray(plan.resources)
      || plan.resources.length > Object.keys(providerServices[plan.provider]).length || new Set(plan.resources).size !== plan.resources.length
      || plan.resources.some(name => typeof name !== 'string' || !Object.hasOwn(providerServices[plan.provider], name))) {
    return result('INVALID_RELEASE_PLAN', ['invalid_or_unknown_configuration']);
  }
  const blockers = [];
  if (plan.budget_rub !== 0) blockers.push('budget_must_be_zero');
  if (plan.environment !== 'staging') blockers.push('production_requires_separate_authorization');
  if (plan.real_data) blockers.push('real_data_not_authorized');
  if (plan.public_access) blockers.push('public_access_not_authorized');
  if (plan.provider === 'local' && plan.resources.length) blockers.push('cloud_resources_in_local_plan');
  if (blockers.length) return result('RELEASE_PLAN_REJECTED', blockers);
  if (plan.provider === 'local') return result('LOCAL_SYNTHETIC_PREPARATION_ONLY', [], true);
  // Free allowances, notifications and per-service throttles do not prove an
  // account-wide zero-ruble ceiling. A plan cannot self-attest that ceiling.
  blockers.push('account_wide_zero_ruble_hard_stop_unverified');
  if (plan.provider === 'cloud-ru') blockers.push('provider_does_not_stop_at_free_tier_limit');
  if (plan.provider === 'sourcecraft-sites') {
    blockers.push('static_host_cannot_run_backend', 'repository_visibility_requires_account_verification',
      'service_workers_unavailable', 'separate_api_and_auth_required');
  }
  if (plan.provider === 'onreza') {
    blockers.push('account_hobby_terms_and_zero_cost_unverified', 'private_object_storage_unverified',
      'hobby_personal_data_agreement_unavailable', 'inactivity_and_backup_policy_requires_review',
      'ydb_runtime_requires_separate_postgresql_adapter');
  }
  if (plan.provider === '67hosting') {
    blockers.push('free_runtime_shared_account_limit_requires_confirmation',
      'russian_region_and_tls_proxy_unverified', 'account_terms_and_other_subscriptions_unverified',
      'separate_publication_approval_required');
    if (plan.resources.includes('always-on')) blockers.push('paid_runtime_forbidden');
    if (plan.resources.includes('postgres-free')) blockers.push('database_not_needed_for_ephemeral_preview');
  }
  for (const service of plan.resources) blockers.push(`${service}:${providerServices[plan.provider][service]}`);
  return result('CLOUD_DEPLOYMENT_BLOCKED', blockers, true);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const file = process.argv[2] || new URL('./cloud-release-plan.json', import.meta.url);
    const assessment = assessCloudReleasePlan(JSON.parse(await readFile(file, 'utf8')));
    console.log(JSON.stringify(assessment, null, 2));
    if (assessment.code !== 'LOCAL_SYNTHETIC_PREPARATION_ONLY') process.exitCode = 2;
  } catch { console.error('INVALID_RELEASE_PLAN'); process.exitCode = 2; }
}
