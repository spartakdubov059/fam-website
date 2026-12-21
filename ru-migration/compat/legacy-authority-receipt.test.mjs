import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createLegacyAuthorityReceiptVerifier } from '../app/backend/services/legacy-authority-receipt.mjs';

test('independent authority receipts bind scope, identity, profile and expiry', () => {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  const now=1800000000;
  const reviewer={id:'reviewer-1',publicKey:publicKey.export({type:'spki',format:'pem'}),
    schools:['school-1'],roles:['school_admin']};
  const verify=createLegacyAuthorityReceiptVerifier({reviewers:[reviewer],now:()=>now*1000});
  const expected={legacyUserId:'legacy-1',profileVersion:'a'.repeat(64),schoolId:'school-1',
    role:'school_admin',personType:'school_staff',issuer:'https://login.yandex.ru',subject:'123'};
  const values=['v1','reviewer-1',expected.legacyUserId,expected.profileVersion,expected.schoolId,
    expected.role,expected.personType,expected.issuer,expected.subject,now-10,now+60,'b'.repeat(64)];
  const signed=v=>{const payload=JSON.stringify(v);return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64url')};};
  const receipt=signed(values);
  assert.equal(verify(receipt,expected),true);
  for (const change of [{subject:'456'},{legacyUserId:'other'},{profileVersion:'c'.repeat(64)},
    {schoolId:'school-2'},{role:'council_member'},{personType:'student'},{issuer:'other'}])
    assert.equal(verify(receipt,{...expected,...change}),false);
  for (const [index,value] of [[1,'unknown'],[4,'school-2'],[5,'council_member'],[9,now+1],
    [10,now],[10,now+4000],[11,'invalid']]) {
    const changed=[...values];changed[index]=value;
    assert.equal(verify(signed(changed),{...expected,...({4:{schoolId:value},5:{role:value}}[index]??{})}),false);
  }
  assert.equal(verify({...receipt,payload:receipt.payload+' '},expected),false);
  assert.equal(verify({...receipt,signature:'a'.repeat(86)},expected),false);
  const self=[...values];self[2]='reviewer-1';
  assert.equal(verify(signed(self),{...expected,legacyUserId:'reviewer-1'}),false);
  assert.throws(()=>createLegacyAuthorityReceiptVerifier({reviewers:[]}));
});

test('verified staff without an elevated role still needs an independent scoped signature',()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519'), now=1800000000;
  const verify=createLegacyAuthorityReceiptVerifier({now:()=>now*1000,reviewers:[{
    id:'reviewer',publicKey:publicKey.export({type:'spki',format:'pem'}),schools:['school'],roles:['student'],
  }]});
  const expected={legacyUserId:'user',profileVersion:'a'.repeat(64),schoolId:'school',
    role:'student',personType:'school_staff',issuer:'https://login.yandex.ru',subject:'123'};
  const payload=JSON.stringify(['v1','reviewer','user',expected.profileVersion,'school','student','school_staff',
    expected.issuer,'123',now-1,now+60,'b'.repeat(64)]);
  const signature=sign(null,Buffer.from(payload),privateKey).toString('base64url');
  assert.equal(verify({payload,signature},expected),true);
  assert.equal(verify({payload,signature},{...expected,personType:'parent'}),false);
});
