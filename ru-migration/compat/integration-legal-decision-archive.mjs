import assert from 'node:assert/strict';
import { Driver } from '@ydbjs/core';
import { query } from '@ydbjs/query';
import { buildLegalConsultation } from '../app/backend/services/fam-legal-consultation.mjs';
import { createYdbLegalDecisionArchive } from '../app/backend/services/fam-legal-decision-archive.mjs';

const driver = new Driver('grpc://127.0.0.1:2136/local');
try {
  await driver.ready();
  const client = query(driver);
  const sql = (strings, ...values) => {
    const statement = client(strings, ...values);
    statement.on('error', () => {});
    return statement;
  };
  sql.begin = client.begin.bind(client);
  const archive = createYdbLegalDecisionArchive(sql);
  const build = revision => buildLegalConsultation({ scope: 'FAM_CURRENT',
    branch: 'codex/fam-ru-synthetic-legal-archive', revision, changedFiles: [] });
  const first = build('a'.repeat(40));
  const second = build('b'.repeat(40));
  const written = await archive.append(first);
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.equal(written.duplicate, false);
  assert.deepEqual(await archive.append(first), { ...written, duplicate: true });
  const next = await archive.append(second);
  assert.equal(next.ok, true);
  assert.equal(next.duplicate, false);
  const listed = await archive.list('FAM_CURRENT');
  assert.equal(listed.ok, true, JSON.stringify(listed, (_key, value) => typeof value === 'bigint' ? value.toString() : value));
  assert.equal(listed.verification.entries, 2);
  assert.equal(listed.entries[1].previous_digest, listed.entries[0].entry_digest);
  assert.equal(JSON.parse(listed.entries[0].decision_json).release_authority, false);
  console.log('YDB_SYNTHETIC_LEGAL_DECISION_ARCHIVE_PASS: append, exact retry, ordered hash chain, independent integrity verification');
} finally {
  await driver.close();
}
