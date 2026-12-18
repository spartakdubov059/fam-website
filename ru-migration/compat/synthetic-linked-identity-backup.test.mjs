import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {sealSyntheticLinkedIdentities,openSyntheticLinkedIdentities,compareSyntheticLinkedIdentities,readSyntheticLinkedIdentities} from './synthetic-linked-identity-backup.mjs';
const row={user_id:'11111111-1111-4111-8111-111111111111',school_id:'synthetic-school',
 issuer:'https://login.yandex.ru',subject:'90000000000000000001',profile_version:'a'.repeat(64),role:'student'};

test('encrypted identity evidence preserves links and rejects tampering or wrong key',()=>{
 const key=randomBytes(32),backup=sealSyntheticLinkedIdentities([row],key);
 assert.equal(backup.ok,true);
 const opened=openSyntheticLinkedIdentities(backup.bytes,key,backup.sha256);
 assert.deepEqual(opened.identities,[row]);
 assert.equal(openSyntheticLinkedIdentities(backup.bytes,randomBytes(32),backup.sha256).ok,false);
 const damaged=Buffer.from(backup.bytes);damaged[damaged.length-1]^=1;
 assert.equal(openSyntheticLinkedIdentities(damaged,key,backup.sha256).ok,false);
 assert.equal(compareSyntheticLinkedIdentities([row],[{...row,subject:'90000000000000000002'}]).ok,false);
 assert.equal(compareSyntheticLinkedIdentities([row],[{...row,role:'school_admin'}]).ok,false);
});
test('reject duplicate, foreign and unsupported identities',()=>{
 const key=randomBytes(32);
 for(const rows of [[row,row],[{...row,issuer:'https://other.invalid'}],[{...row,subject:'123'}],[{...row,role:'admin'}]])
  assert.equal(sealSyntheticLinkedIdentities(rows,key).ok,false);
});
test('read rejects broken links and invalid scope without writing',async()=>{
 const sql=async()=>[[{...row,link_issuer:row.issuer,link_subject:'90000000000000000002',
  staged_version:row.profile_version,staged_school:row.school_id,ready:false}]];
 assert.equal((await readSyntheticLinkedIdentities(sql,[row.user_id])).code,'SYNTHETIC_IDENTITY_LINK_CONFLICT_SUBJECT');
 assert.equal((await readSyntheticLinkedIdentities(sql,[row.user_id,row.user_id])).ok,false);
});

test('council membership survives an encrypted identity backup without granting a role',()=>{
 const council={...row,role:'council_member'},key=randomBytes(32);
 const backup=sealSyntheticLinkedIdentities([council],key);
 assert.equal(backup.ok,true);
 assert.deepEqual(openSyntheticLinkedIdentities(backup.bytes,key,backup.sha256).identities,[council]);
 assert.equal(compareSyntheticLinkedIdentities([council],[row]).ok,false);
});
