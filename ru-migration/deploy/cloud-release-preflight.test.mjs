import './yandex-readonly-preflight.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assessCloudReleasePlan } from './cloud-release-preflight.mjs';
import './yandex-version-binding.test.mjs';
import './yandex-container-revision.test.mjs';
const plan = JSON.parse(await readFile(new URL('./cloud-release-plan.json', import.meta.url), 'utf8'));
test('zero budget cloud plan remains blocked even when all planned resources are free-tier candidates', () => {
  const result = assessCloudReleasePlan(plan);
  assert.equal(result.code, 'CLOUD_DEPLOYMENT_BLOCKED');
  assert.equal(result.cloud_deployment_authorized, false); assert.equal(result.resources_created, false);
  assert.ok(result.blockers.includes('account_wide_zero_ruble_hard_stop_unverified'));
  assert.ok(result.blockers.includes('object-storage:storage_operations_and_traffic'));
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('./cloud-release-preflight.mjs', import.meta.url))], { encoding: 'utf8' });
  assert.equal(cli.status, 2); assert.equal(JSON.parse(cli.stdout).cloud_deployment_authorized, false);
});
test('no self-attested billing override, secrets, production or real data', () => {
  for (const change of [{ hard_stop_verified: true }, { token: 'secret' }, { resources: ['unknown'] },
    { resources: ['postbox','postbox'] }, { budget_rub: 1 }, { environment: 'production' }, { real_data: true }, { public_access: true }]) {
    assert.equal(assessCloudReleasePlan({ ...plan, ...change }).cloud_deployment_authorized, false);
    assert.notEqual(assessCloudReleasePlan({ ...plan, ...change }).code, 'LOCAL_SYNTHETIC_PREPARATION_ONLY');
  }
  const local = assessCloudReleasePlan({ ...plan, provider: 'local', resources: [] });
  assert.equal(local.code, 'LOCAL_SYNTHETIC_PREPARATION_ONLY'); assert.equal(local.local_preparation_allowed, true);
  assert.equal(local.cloud_deployment_authorized, false);
});

test('alternative providers cannot authorize deployment from free-tier claims', () => {
  const cloudRu = assessCloudReleasePlan({ ...plan, provider: 'cloud-ru', resources: ['container-apps', 'object-storage'] });
  assert.equal(cloudRu.cloud_deployment_authorized, false);
  assert.ok(cloudRu.blockers.includes('provider_does_not_stop_at_free_tier_limit'));
  assert.ok(cloudRu.blockers.includes('container-apps:compute_and_runtime'));
  assert.equal(assessCloudReleasePlan({ ...plan, provider: 'cloud-ru' }).code, 'INVALID_RELEASE_PLAN');
  const staticHost = assessCloudReleasePlan({ ...plan, provider: 'sourcecraft-sites', resources: ['static-hosting'] });
  assert.equal(staticHost.cloud_deployment_authorized, false);
  assert.ok(staticHost.blockers.includes('static_host_cannot_run_backend'));
  assert.ok(staticHost.blockers.includes('repository_visibility_requires_account_verification'));
  assert.ok(staticHost.blockers.includes('service_workers_unavailable'));
  const onreza = assessCloudReleasePlan({ ...plan, provider: 'onreza', resources: ['functions','managed-postgresql'] });
  assert.equal(onreza.cloud_deployment_authorized, false);
  assert.ok(onreza.blockers.includes('account_hobby_terms_and_zero_cost_unverified'));
  assert.ok(onreza.blockers.includes('private_object_storage_unverified'));
  assert.ok(onreza.blockers.includes('hobby_personal_data_agreement_unavailable'));
  assert.ok(onreza.blockers.includes('ydb_runtime_requires_separate_postgresql_adapter'));
  assert.equal(assessCloudReleasePlan({ ...plan, provider: 'onreza' }).code, 'INVALID_RELEASE_PLAN');
});

test('67hosting preview never authorizes paid runtime or publication', async () => {
  const candidate = JSON.parse(await readFile(new URL('./67hosting-preview-plan.json', import.meta.url), 'utf8'));
  const result = assessCloudReleasePlan(candidate);
  assert.equal(result.code, 'CLOUD_DEPLOYMENT_BLOCKED');
  assert.equal(result.resources_created, false);
  assert.ok(result.blockers.includes('separate_publication_approval_required'));
  assert.ok(result.blockers.includes('free_runtime_shared_account_limit_requires_confirmation'));
  assert.ok(assessCloudReleasePlan({ ...candidate, resources: ['always-on'] }).blockers.includes('paid_runtime_forbidden'));
  assert.equal(assessCloudReleasePlan({ ...candidate, public_access: true }).code, 'RELEASE_PLAN_REJECTED');
});
