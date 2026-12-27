import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Timestamp, Uint64 } from '@ydbjs/value/primitive';
import { buildLegalConsultation } from './fam-legal-consultation.mjs';

const SCOPES = new Set(['FAM_CURRENT', 'FAM_RU', 'SHARED']);
const SHA256 = /^[0-9a-f]{64}$/;
const STATUSES = new Set(['advisory_review_pending', 'no_trigger_detected_not_legal_approval']);
const ARCHIVE_PAGE_SIZE = 200;

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function isoDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError('invalid archive timestamp');
  return date.toISOString();
}

function canonicalDecision(consultation) {
  if (!consultation || typeof consultation !== 'object' || Array.isArray(consultation)
      || consultation.schema_version !== 1 || consultation.role !== 'LEGAL'
      || !SCOPES.has(consultation.scope) || !STATUSES.has(consultation.status)
      || consultation.legal_opinion !== false || consultation.release_authority !== false
      || consultation.human_review_required !== (consultation.status === 'advisory_review_pending')
      || !consultation.source_verification || typeof consultation.source_verification !== 'object'
      || !Array.isArray(consultation.source_verification.sources)
      || !Array.isArray(consultation.risk_categories) || !Array.isArray(consultation.risk_options)
      || !Array.isArray(consultation.unresolved_questions) || !consultation.qwen_guidance
      || typeof consultation.qwen_guidance !== 'object') {
    throw new TypeError('invalid advisory legal consultation');
  }
  const taskKey = consultation.evidence?.task_key ?? undefined;
  const taskEventCode = consultation.evidence?.task_event_code ?? undefined;
  const expected = buildLegalConsultation({ scope: consultation.scope, branch: consultation.branch,
    revision: consultation.revision, changedFiles: [], taskKey, taskEventCode });
  if (!isDeepStrictEqual(consultation, expected)) {
    throw new TypeError('archive accepts only generated, allowlisted advisory records');
  }
  if (!/^[0-9a-f]{40}$/i.test(consultation.revision || '')
      || typeof consultation.branch !== 'string' || consultation.branch.length < 1
      || consultation.branch.length > 200 || consultation.branch.includes('..')) {
    throw new TypeError('invalid consultation revision context');
  }
  // Persist only the generated advisory contract. Do not archive task payloads,
  // user text, model prompts, secrets, or arbitrary request fields.
  const decision = {
    schema_version: consultation.schema_version,
    scope: consultation.scope,
    branch: consultation.branch,
    revision: consultation.revision.toLowerCase(),
    risk_categories: [...consultation.risk_categories].sort(),
    status: consultation.status,
    provisional_priority: consultation.provisional_priority,
    source_verification: {
      status: consultation.source_verification.status,
      sources: consultation.source_verification.sources,
      checked_at: consultation.source_verification.checked_at,
    },
    unresolved_questions: consultation.unresolved_questions,
    scope_assessments: consultation.scope_assessments,
    evidence: {
      changed_file_count: consultation.evidence.changed_file_count,
      task_key: consultation.evidence.task_key,
      task_event_code: consultation.evidence.task_event_code,
      signal_source: consultation.evidence.signal_source,
      risk_counts: consultation.evidence.risk_counts,
    },
    risk_options: consultation.risk_options,
    qwen_guidance: consultation.qwen_guidance,
    legal_opinion: false,
    release_authority: false,
    independent_review: consultation.independent_review,
  };
  const json = JSON.stringify(decision);
  if (Buffer.byteLength(json) > 32_768) throw new TypeError('legal consultation exceeds archive limit');
  return { decision, json, decisionDigest: digest(json) };
}

function rowSequence(value) {
  const raw = typeof value === 'bigint' ? value
    : value && typeof value === 'object' && typeof value.value === 'bigint' ? value.value : value;
  const number = Number(raw);
  if (!Number.isSafeInteger(number) || number < 1) throw new TypeError('invalid archive sequence');
  return number;
}

function chainDigest({ scope, sequence, previousDigest, decisionDigest, createdAt }) {
  return digest(JSON.stringify([scope, sequence, previousDigest, decisionDigest, createdAt]));
}

// Use a single transaction for append's complete read and write. A malformed
// or non-advancing page must never be treated as the end of the journal.
async function readArchiveRows(sql, scope) {
  const rows = [];
  let cursor = null;
  for (;;) {
    const result = cursor === null
      ? await sql`SELECT scope, sequence, entry_digest, previous_digest, branch, revision,
          status, decision_digest, decision_json, created_at FROM fam_legal_decision_archive
          WHERE scope = ${scope} ORDER BY sequence ASC LIMIT 200;`
      : await sql`SELECT scope, sequence, entry_digest, previous_digest, branch, revision,
          status, decision_digest, decision_json, created_at FROM fam_legal_decision_archive
          WHERE scope = ${scope} AND sequence > ${new Uint64(BigInt(cursor))} ORDER BY sequence ASC LIMIT 200;`;
    const page = result?.[0];
    if (!Array.isArray(page) || page.length > ARCHIVE_PAGE_SIZE) throw new Error('invalid archive page');
    for (const row of page) {
      const sequence = rowSequence(row.sequence);
      if (row.scope !== scope || (cursor !== null && sequence <= cursor)) throw new Error('invalid archive cursor');
      rows.push(row);
      cursor = sequence;
    }
    if (page.length < ARCHIVE_PAGE_SIZE) return rows;
  }
}

export function verifyLegalDecisionArchive(rows) {
  if (!Array.isArray(rows)) return { ok: false, code: 'INVALID_ARCHIVE_ROWS' };
  const ordered = [...rows];
  try { ordered.sort((a, b) => rowSequence(a.sequence) - rowSequence(b.sequence)); }
  catch { return { ok: false, code: 'INVALID_ARCHIVE_ROW' }; }
  let previousDigest = null;
  const scope = ordered[0]?.scope;
  try {
    for (let index = 0; index < ordered.length; index += 1) {
      const row = ordered[index];
      const sequence = rowSequence(row.sequence);
      if (sequence !== index + 1 || !SCOPES.has(row.scope) || row.scope !== scope
          || (row.previous_digest ?? null) !== previousDigest
          || !SHA256.test(row.entry_digest || '') || !SHA256.test(row.decision_digest || '')) {
        return { ok: false, code: 'ARCHIVE_CHAIN_GAP_OR_TAMPER' };
      }
      const json = typeof row.decision_json === 'string' ? row.decision_json : '';
      if (digest(json) !== row.decision_digest) return { ok: false, code: 'ARCHIVE_DECISION_TAMPER' };
      const consultation = JSON.parse(json);
      if (consultation.scope !== row.scope || consultation.branch !== row.branch
          || consultation.revision !== row.revision || consultation.status !== row.status
          || consultation.legal_opinion !== false || consultation.release_authority !== false) {
        return { ok: false, code: 'ARCHIVE_DECISION_MISMATCH' };
      }
      const createdAt = isoDate(row.created_at);
      const expected = chainDigest({ scope: row.scope, sequence, previousDigest,
        decisionDigest: row.decision_digest, createdAt });
      if (expected !== row.entry_digest) return { ok: false, code: 'ARCHIVE_CHAIN_TAMPER' };
      previousDigest = row.entry_digest;
    }
  } catch {
    return { ok: false, code: 'INVALID_ARCHIVE_ROW' };
  }
  return { ok: true, code: 'ARCHIVE_CHAIN_VALID', entries: ordered.length, head_digest: previousDigest };
}

export function createYdbLegalDecisionArchive(sql, { now = () => new Date(), maxRetries = 3 } = {}) {
  if (typeof sql !== 'function' || typeof sql.begin !== 'function'
      || typeof now !== 'function' || !Number.isInteger(maxRetries) || maxRetries < 1 || maxRetries > 5) {
    throw new TypeError('invalid legal decision archive configuration');
  }
  return Object.freeze({
    async append(consultation) {
      let prepared;
      try { prepared = canonicalDecision(consultation); } catch { return { ok: false, code: 'INVALID_CONSULTATION' }; }
      for (let attempt = 0; attempt < maxRetries; attempt += 1) {
        try {
          const result = await sql.begin(async tx => {
            const rows = await readArchiveRows(tx, consultation.scope);
            const verification = verifyLegalDecisionArchive(rows);
            if (!verification.ok) return { ok: false, code: verification.code };
            const found = rows.find(row => row.decision_digest === prepared.decisionDigest);
            if (found) return { ok: true, code: 'ARCHIVED', entry_digest: found.entry_digest, duplicate: true };

            const sequence = verification.entries + 1;
            if (!Number.isSafeInteger(sequence)) throw new Error('archive sequence exhausted');
            const previousDigest = verification.head_digest;
            const createdAt = isoDate(now());
            const entryDigest = chainDigest({ scope: consultation.scope, sequence, previousDigest,
              decisionDigest: prepared.decisionDigest, createdAt });
            await tx`INSERT INTO fam_legal_decision_archive
              (scope, sequence, entry_digest, previous_digest, branch, revision, status,
               decision_digest, decision_json, created_at)
              VALUES (${consultation.scope}, ${new Uint64(BigInt(sequence))}, ${entryDigest},
                IF(${previousDigest === null}, CAST(NULL AS Utf8?), ${previousDigest ?? ''}),
                ${consultation.branch}, ${consultation.revision.toLowerCase()},
                ${consultation.status}, ${prepared.decisionDigest}, ${prepared.json}, ${new Timestamp(new Date(createdAt))});`;
            return { ok: true, code: 'ARCHIVED', entry_digest: entryDigest, duplicate: false };
          });
          return result;
        } catch {
          // A concurrent append can claim the same next sequence. Re-read inside
          // a fresh transaction; exact retries become idempotent, other writers
          // advance from the committed head.
        }
      }
      return { ok: false, code: 'ARCHIVE_WRITE_FAILED' };
    },
    async list(scope) {
      if (!SCOPES.has(scope)) return { ok: false, code: 'INVALID_SCOPE' };
      try {
        const rows = await readArchiveRows(sql, scope);
        const verification = verifyLegalDecisionArchive(rows);
        return verification.ok ? { ok: true, entries: rows, verification }
          : { ok: false, code: verification.code, verification };
      } catch {
        return { ok: false, code: 'ARCHIVE_READ_FAILED' };
      }
    },
  });
}
