import { randomBytes } from 'node:crypto';

// Dormant until a trusted Yandex session adapter and isolated repository are supplied.
// A challenge grants no access. Both fresh proofs and the final transaction remain required.
export function createLegacyLinkChallengeIssuer({ authenticateTarget, repository, now = Date.now } = {}) {
  const unavailable = () => ({ ok: false, code: 'LINK_UNAVAILABLE' });
  const configured = typeof authenticateTarget === 'function' && typeof repository?.issueProofChallenge === 'function' && typeof now === 'function';
  return Object.freeze({
    available: configured,
    async issue(input, request) {
      if (!configured || !input || typeof input !== 'object' || Array.isArray(input)
          || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'legacyUserId')
          || typeof input.legacyUserId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.legacyUserId)) return unavailable();
      try {
        const identity = await authenticateTarget(request), milliseconds = now();
        const confirmedAt = identity?.step_up_confirmed_at ?? identity?.authenticated_at;
        if (!identity || identity.issuer !== 'https://login.yandex.ru' || typeof identity.subject !== 'string'
            || !/^\d{1,40}$/.test(identity.subject) || !Number.isSafeInteger(milliseconds) || milliseconds < 0
            || !Number.isSafeInteger(confirmedAt) || confirmedAt < 0
            || confirmedAt > Math.floor(milliseconds / 1000)
            || Math.floor(milliseconds / 1000) - confirmedAt > 300) return unavailable();
        const challengeId = randomBytes(32).toString('hex');
        const result = await repository.issueProofChallenge({ challengeId, legacyUserId: input.legacyUserId,
          issuer: identity.issuer, subject: identity.subject });
        return result?.ok === true && result.code === 'CHALLENGE_ISSUED'
          ? { ok: true, code: 'CHALLENGE_ISSUED', challengeId } : unavailable();
      } catch { return unavailable(); }
    },
  });
}
