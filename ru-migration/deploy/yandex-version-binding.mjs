// Offline comparison of a trusted GetVersionByTag response with a reviewed
// release record. Tags can be reassigned, so repeat this check before use.
// This does not inspect IAM, authorize deployment or establish a cost ceiling.
export function verifyYandexVersionBinding(expected, observed) {
  const id = value => typeof value === 'string' && /^[a-z0-9]{20,50}$/.test(value);
  const tag = value => typeof value === 'string' && /^[a-z][-_0-9a-z]{0,62}$/.test(value);
  const fields = ['functionId', 'versionId', 'tag', 'serviceAccountId', 'entrypoint'];
  if (!expected || typeof expected !== 'object' || Object.keys(expected).length !== fields.length
    || !fields.every(key => Object.hasOwn(expected, key)) || !id(expected.functionId)
    || !id(expected.versionId) || !id(expected.serviceAccountId) || !tag(expected.tag)
    || !['index.handler', 'timer.handler'].includes(expected.entrypoint))
    return { ok:false, code:'INVALID_VERSION_BINDING', deployment_authorized:false };
  if (!observed || observed.status !== 'ACTIVE' || observed.id !== expected.versionId
    || observed.functionId !== expected.functionId || observed.serviceAccountId !== expected.serviceAccountId
    || observed.entrypoint !== expected.entrypoint || !Array.isArray(observed.tags)
    || !observed.tags.includes(expected.tag))
    return { ok:false, code:'VERSION_BINDING_MISMATCH', deployment_authorized:false };
  return { ok:true, code:'VERSION_BINDING_MATCHED', deployment_authorized:false };
}
