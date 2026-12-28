import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const source = readFileSync(new URL('../deploy/api-gateway.openapi.yaml', import.meta.url), 'utf8');

function verifyTemplate(text) {
  const spec = parse(text);
  assert.equal(spec.openapi, '3.0.0');
  assert.deepEqual(Object.keys(spec.paths).sort(), ['/', '/{proxy+}']);
  for (const [path, route] of Object.entries(spec.paths)) {
    const operation = route['x-yc-apigateway-any-method'];
    assert.ok(operation, path);
    const integration = operation['x-yc-apigateway-integration'];
    assert.ok(integration, path);
    assert.equal(integration.type, 'cloud_functions', path);
    assert.equal(integration.payload_format_version, '0.1', path);
    assert.equal(integration.function_id, 'REPLACE_WITH_PRIVATE_FUNCTION_ID', path);
    assert.equal(integration.tag, 'REPLACE_WITH_REVIEWED_VERSION_TAG', path);
    assert.equal(integration.service_account_id, 'REPLACE_WITH_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID', path);
    assert.equal(integration.context?.expectedFunctionVersionId, 'REPLACE_WITH_REVIEWED_FUNCTION_VERSION_ID', path);
  }
  assert.equal(spec.paths['/{proxy+}']['x-yc-apigateway-any-method'].parameters[0].name, 'proxy');
}

test('gateway template parses and binds both routes to a private reviewed function', () => {
  verifyTemplate(source);
});

test('rejects invalid YAML and a version context outside the integration', () => {
  assert.throws(() => verifyTemplate(source.replace('        tag:', '      tag:')));
  assert.throws(() => verifyTemplate(source.replace('        context:\n          expectedFunctionVersionId:',
    '      context:\n        expectedFunctionVersionId:')));
});

import { renderYandexGateway } from '../deploy/render-yandex-gateway.mjs';

function bindingFixture() {
  const expected = {
    functionId: 'f'.repeat(20), versionId: 'v'.repeat(20),
    tag: 'reviewed', serviceAccountId: 's'.repeat(20), entrypoint: 'index.handler'
  };
  return {
    expected,
    observed: {
      id: expected.versionId, functionId: expected.functionId,
      serviceAccountId: expected.serviceAccountId, entrypoint: expected.entrypoint,
      status: 'ACTIVE', tags: [expected.tag]
    },
    gatewayServiceAccountId: 'g'.repeat(20)
  };
}

test('renders both routes with reviewed binding and separate gateway identity', () => {
  const fixture = bindingFixture();
  const result = parse(renderYandexGateway(fixture));
  for (const route of Object.values(result.paths)) {
    const integration = route['x-yc-apigateway-any-method']['x-yc-apigateway-integration'];
    assert.equal(integration.function_id, fixture.expected.functionId);
    assert.equal(integration.tag, fixture.expected.tag);
    assert.equal(integration.service_account_id, fixture.gatewayServiceAccountId);
    assert.equal(integration.context.expectedFunctionVersionId, fixture.expected.versionId);
  }
});

test('rejects stale versions, timer entrypoints, unsafe values and modified templates', () => {
  const stale = bindingFixture();
  stale.observed.tags = ['other'];
  assert.throws(() => renderYandexGateway(stale), /VERSION_BINDING_MISMATCH/);
  const timer = bindingFixture();
  timer.expected.entrypoint = timer.observed.entrypoint = 'timer.handler';
  assert.throws(() => renderYandexGateway(timer), /INVALID_GATEWAY_ENTRYPOINT/);
  const unsafe = bindingFixture();
  unsafe.gatewayServiceAccountId = 'bad\nvalue';
  assert.throws(() => renderYandexGateway(unsafe), /INVALID_GATEWAY_SERVICE_ACCOUNT/);
  assert.throws(() => renderYandexGateway(bindingFixture(), source + '\n'), /GATEWAY_TEMPLATE_CHANGED/);
});
