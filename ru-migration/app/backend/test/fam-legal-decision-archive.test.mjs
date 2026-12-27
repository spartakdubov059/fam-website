import test from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp } from '@ydbjs/value/primitive';
import { createYdbLegalDecisionArchive, verifyLegalDecisionArchive } from '../services/fam-legal-decision-archive.mjs';
import { buildLegalConsultation } from '../services/fam-legal-consultation.mjs';

const at = new Date('2026-12-04T10:00:00.000Z');
const consultation = (revision = 'a'.repeat(40), scope = 'FAM_RU') => buildLegalConsultation({
  scope, branch: 'codex/fam-ru-legal-archive-test', revision, changedFiles: [],
});

function memorySql() {
  const rows = [];
  const sequenceNumber = value => Number(value?.value ?? value);
  const sql = (strings, ...values) => run(strings, values);
  const run = (strings, values) => {
    const query = strings.join('?');
    if (query.includes('SELECT sequence, entry_digest FROM fam_legal_decision_archive')
        && query.includes('decision_digest =')) {
      return Promise.resolve([rows.filter(row => row.scope === values[0] && row.decision_digest === values[1])]);
    }
    if (query.includes('SELECT sequence, entry_digest FROM fam_legal_decision_archive')) {
      return Promise.resolve([rows.filter(row => row.scope === values[0]).sort((a, b) => Number(b.sequence) - Number(a.sequence)).slice(0, 1)]);
    }
    if (query.includes('INSERT INTO fam_legal_decision_archive')) {
      const [scope, sequence, entry_digest, previousIsNull, previousValue, branch, revision, status,
        decision_digest, decision_json, created_at] = values;
      if (rows.some(row => row.scope === scope && sequenceNumber(row.sequence) === sequenceNumber(sequence))) throw new Error('duplicate key');
      rows.push({ scope, sequence, entry_digest, previous_digest: previousIsNull ? null : previousValue, branch, revision, status,
        decision_digest, decision_json, created_at: created_at instanceof Timestamp ? new Date(Number(created_at.value / 1000n)) : created_at });
      return Promise.resolve([[]]);
    }
    if (query.includes('SELECT scope, sequence, entry_digest')) {
      return Promise.resolve([rows.filter(row => row.scope === values[0]
        && (values.length === 1 || sequenceNumber(row.sequence) > sequenceNumber(values[1])))
        .sort((a, b) => sequenceNumber(a.sequence) - sequenceNumber(b.sequence)).slice(0, 200)]);
    }
    throw new Error('unexpected synthetic query');
  };
  sql.begin = callback => callback((strings, ...values) => run(strings, values));
  return { sql, rows };
}

test('LEGAL archive stores scoped advisory decisions as a tamper-evident append-only chain', async () => {
  const { sql, rows } = memorySql();
  const archive = createYdbLegalDecisionArchive(sql, { now: () => at });
  const first = consultation();
  const second = consultation('b'.repeat(40));
  const firstReceipt = await archive.append(first);
  assert.equal(firstReceipt.ok, true);
  assert.equal(firstReceipt.duplicate, false);
  assert.equal((await archive.append(first)).entry_digest, firstReceipt.entry_digest);
  assert.equal((await archive.append(first)).duplicate, true);
  const secondReceipt = await archive.append(second);
  assert.equal(secondReceipt.ok, true);
  assert.equal(secondReceipt.duplicate, false);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].previous_digest, rows[0].entry_digest);
  assert.equal(JSON.parse(rows[0].decision_json).legal_opinion, false);
  assert.equal(JSON.parse(rows[0].decision_json).release_authority, false);
  assert.equal(JSON.parse(rows[0].decision_json).evidence.task_key, null);
  assert.equal(JSON.parse(rows[0].decision_json).evidence.task_event_code, null);
  assert.deepEqual(await archive.list('FAM_RU').then(result => result.verification), {
    ok: true, code: 'ARCHIVE_CHAIN_VALID', entries: 2, head_digest: secondReceipt.entry_digest,
  });
  assert.deepEqual(await archive.list('FAM_CURRENT'), {
    ok: true, entries: [], verification: { ok: true, code: 'ARCHIVE_CHAIN_VALID', entries: 0, head_digest: null },
  });
});

test('LEGAL archive verifies and appends beyond the first page', async () => {
  const { sql, rows } = memorySql();
  const archive = createYdbLegalDecisionArchive(sql, { now: () => at });
  for (let i = 0; i < 201; i++) {
    const receipt = await archive.append(consultation(i.toString(16).padStart(40, '0')));
    assert.equal(receipt.ok, true);
  }
  const listed = await archive.list('FAM_RU');
  assert.equal(listed.verification.entries, 201);
  rows[200].decision_json = 'tampered';
  assert.deepEqual(await archive.append(consultation()), { ok: false, code: 'ARCHIVE_DECISION_TAMPER' });
  assert.equal(rows.length, 201);
});

test('LEGAL archive never skips an invalid zero sequence', async () => {
  const { sql, rows } = memorySql();
  const archive = createYdbLegalDecisionArchive(sql, { now: () => at });
  assert.equal((await archive.append(consultation())).ok, true);
  rows[0].sequence = 0;
  assert.equal((await archive.list('FAM_RU')).ok, false);
  assert.equal((await archive.append(consultation('b'.repeat(40)))).ok, false);
  assert.equal(rows.length, 1);
});

test('LEGAL archive keeps only bounded allowlisted task event evidence', async () => {
  const { sql, rows } = memorySql();
  const archive = createYdbLegalDecisionArchive(sql, { now: () => new Date('2026-12-04T08:00:00.000Z') });
  const guidance = buildLegalConsultation({ scope: 'FAM_RU', branch: 'codex/famru-auth-check',
    revision: 'd'.repeat(40), changedFiles: [], taskKey: 'audit_client_resilience',
    taskEventCode: 'auth_backend_failed' });
  const receipt = await archive.append(guidance);
  assert.equal(receipt.ok, true);
  const archived = JSON.parse(rows[0].decision_json);
  assert.equal(archived.evidence.task_event_code, 'auth_backend_failed');
  assert.deepEqual(archived.evidence.risk_counts, guidance.evidence.risk_counts);
  assert.equal(Object.hasOwn(archived, 'changed_files'), false);
  assert.equal(Object.hasOwn(archived, 'personal_data'), false);
});

test('LEGAL archive detects altered decisions, deleted sequence links, and refuses release claims', async () => {
  const { sql, rows } = memorySql();
  const archive = createYdbLegalDecisionArchive(sql, { now: () => at });
  await archive.append(consultation());
  await archive.append(consultation('b'.repeat(40)));
  const original = rows[0].decision_json;
  rows[0].decision_json = original.replace('advisory_review_pending', 'approved');
  assert.equal((await archive.list('FAM_RU')).code, 'ARCHIVE_DECISION_TAMPER');
  assert.deepEqual(await archive.append(consultation()), { ok: false, code: 'ARCHIVE_DECISION_TAMPER' });
  assert.deepEqual(await archive.append(consultation('c'.repeat(40))), { ok: false, code: 'ARCHIVE_DECISION_TAMPER' });
  assert.equal(rows.length, 2);
  rows[0].decision_json = original;
  assert.equal(verifyLegalDecisionArchive([rows[1]]).code, 'ARCHIVE_CHAIN_GAP_OR_TAMPER');
  const first = rows.shift();
  assert.deepEqual(await archive.append(consultation('c'.repeat(40))), { ok: false, code: 'ARCHIVE_CHAIN_GAP_OR_TAMPER' });
  rows.unshift(first);
  assert.deepEqual(await archive.append({ ...consultation(), release_authority: true }), {
    ok: false, code: 'INVALID_CONSULTATION',
  });
  assert.deepEqual(await archive.append({ ...consultation(), legal_opinion: true }), {
    ok: false, code: 'INVALID_CONSULTATION',
  });
  assert.deepEqual(await archive.list('UNKNOWN'), { ok: false, code: 'INVALID_SCOPE' });
});
