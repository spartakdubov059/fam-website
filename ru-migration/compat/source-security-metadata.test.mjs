import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectSourceSecurityMetadata,verifySourceSecurityReview} from './source-security-metadata.mjs';

function fixture(){
  let definition='private literal',released=0,rollback=0;
  const pool={async connect(){return {
    async query(sql){
      if(sql==='ROLLBACK')rollback++;
      if(sql.trimStart().startsWith('SELECT'))return {rows:[
        {name:'synthetic.b',definition},{name:'synthetic.a',definition:'second'}]};
      return {rows:[]};
    },release(){released++;}
  };}};
  return {pool,change(){definition='changed';},counts:()=>({released,rollback})};
}
test('security review binds canonical metadata without returning definitions',async()=>{
  const f=fixture(),snapshot=await inspectSourceSecurityMetadata(f.pool);
  assert.equal(snapshot.ok,true);
  assert.equal(JSON.stringify(snapshot).includes('private literal'),false);
  assert.deepEqual(snapshot.categories.policies.map(([name])=>name),['synthetic.a','synthetic.b']);
  assert.equal((await verifySourceSecurityReview(f.pool,null)).code,'SOURCE_SECURITY_REVIEW_REQUIRED');
  const review={decision:'approved',digest:snapshot.digest};
  assert.equal((await verifySourceSecurityReview(f.pool,review)).ok,true);
  f.change();
  assert.equal((await verifySourceSecurityReview(f.pool,review)).code,'SOURCE_SECURITY_REVIEW_MISMATCH');
});
test('failed metadata query rolls back without returning its error text',async()=>{
  let rolledBack=false,released=false;
  const pool={async connect(){return {async query(sql){
    if(sql==='ROLLBACK'){rolledBack=true;return {};}
    if(sql.trimStart().startsWith('SELECT'))throw Error('sensitive SQL');
    return {};
  },release(){released=true;}};}};
  const result=await inspectSourceSecurityMetadata(pool);
  assert.equal(result.ok,false);assert.equal(JSON.stringify(result).includes('sensitive SQL'),false);
  assert.equal(rolledBack,true);assert.equal(released,true);
});
