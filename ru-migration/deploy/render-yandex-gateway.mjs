import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { verifyYandexVersionBinding } from './yandex-version-binding.mjs';

const template = readFileSync(new URL('./api-gateway.openapi.yaml', import.meta.url), 'utf8');
const templateHash = '5bb619092374e509c9b7abd7bcbef16e36d14a280d4c10fabe6afcaf34b3e063';

// Offline rendering only. Observations must come from an authorized operator.
// A rendered file grants no deployment permission and establishes no cost limit.
export function renderYandexGateway({ expected, observed, gatewayServiceAccountId } = {}, source = template) {
  if (createHash('sha256').update(source).digest('hex') !== templateHash)
    throw new Error('GATEWAY_TEMPLATE_CHANGED');
  if (typeof gatewayServiceAccountId !== 'string' || !/^[a-z0-9]{20,50}$/.test(gatewayServiceAccountId))
    throw new Error('INVALID_GATEWAY_SERVICE_ACCOUNT');
  const binding = verifyYandexVersionBinding(expected, observed);
  if (!binding.ok) throw new Error(binding.code);
  if (expected.entrypoint !== 'index.handler') throw new Error('INVALID_GATEWAY_ENTRYPOINT');
  const values = {
    REPLACE_WITH_PRIVATE_FUNCTION_ID: expected.functionId,
    REPLACE_WITH_REVIEWED_VERSION_TAG: expected.tag,
    REPLACE_WITH_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID: gatewayServiceAccountId,
    REPLACE_WITH_REVIEWED_FUNCTION_VERSION_ID: expected.versionId
  };
  let result = source;
  for (const [placeholder, value] of Object.entries(values)) {
    if (result.split(placeholder).length !== 3) throw new Error('GATEWAY_TEMPLATE_CHANGED');
    result = result.replaceAll(placeholder, value);
  }
  if (result.includes('REPLACE_WITH_')) throw new Error('UNRESOLVED_PLACEHOLDER');
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) {
    process.stderr.write('Usage: node render-yandex-gateway.mjs binding.json output.yaml\n');
    process.exitCode = 1;
  } else {
    try {
      const rendered = renderYandexGateway(JSON.parse(readFileSync(process.argv[2], 'utf8')));
      writeFileSync(process.argv[3], rendered, { flag: 'wx', mode: 0o600 });
      process.stdout.write('Offline gateway configuration written. Deployment remains unauthorized.\n');
    } catch (error) {
      process.stderr.write('Gateway rendering failed: ' + error.message + '\n');
      process.exitCode = 1;
    }
  }
}
