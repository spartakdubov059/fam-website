import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID,createHash} from 'node:crypto';
import {legacyIdeaQueueDigest} from './idea-queue-reconciliation.mjs';
import {createPostgresIdeaQueueReader,exportLegacyIdeaQueue} from './idea-queue-source-export.mjs';
if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,database:'synthetic_famru'};
const admin=new pg.Pool({...base,user:'postgres',password:'synthetic-local-only'});
const reader=new pg.Pool({...base,user:'synthetic_idea_queue_reader',password:'synthetic-queue-only'});
const user=randomUUID(),idea=randomUUID(),id=randomUUID(),time='2026-11-24T11:00:00.123456Z';
const path=user+'/idea_'+idea+'.jpg';
const row={id,idea_id:idea,user_id:user,school_id:'synthetic',image_path:path,status:'queued',attempts:0,
  next_attempt_at:time,locked_until:null,last_reason_code:null,last_reason:null,created_at:time,updated_at:time};
try{
  await admin.query(`CREATE TABLE private.idea_image_moderation_queue(id uuid PRIMARY KEY,idea_id uuid,user_id uuid,
    school_id text,image_path text,status text,attempts integer,next_attempt_at timestamptz,locked_until timestamptz,
    last_reason_code text,last_reason text,created_at timestamptz,updated_at timestamptz);
    CREATE ROLE synthetic_idea_queue_reader LOGIN PASSWORD 'synthetic-queue-only';
    GRANT USAGE ON SCHEMA private TO synthetic_idea_queue_reader;
    GRANT SELECT ON private.idea_image_moderation_queue TO synthetic_idea_queue_reader;`);
  const values=Object.values(row);
  await admin.query('INSERT INTO private.idea_image_moderation_queue VALUES('+values.map((_,i)=>'$'+(i+1)).join(',')+')',values);
  await assert.rejects(reader.query('UPDATE private.idea_image_moderation_queue SET attempts=1'));
  const snapshotReader=createPostgresIdeaQueueReader(reader);
  assert.equal((await snapshotReader.readSnapshot()).rows[0].created_at,time);
  const config={snapshotReader,ideas:[{id:idea,user_id:user,school_id:'synthetic',image_paths:[path]}],
    mediaPlan:{ok:true,idea_images:[{idea_id:idea,image_index:0,user_id:user,school_id:'synthetic',object_key:'private-target'}],
      image_integrity:[{idea_id:idea,image_index:0,object_key:'private-target',
        source_key_sha256:createHash('sha256').update(path).digest('hex')}]},
    decisions:[{queue_id:id,source_sha256:legacyIdeaQueueDigest(row),reviewed_by:randomUUID(),
      reviewed_at:'2026-11-25T00:00:00Z',decision:'requeue'}]};
  assert.equal((await exportLegacyIdeaQueue(config)).ok,true);
  await admin.query('UPDATE private.idea_image_moderation_queue SET attempts=1 WHERE id=$1',[id]);
  assert.equal((await exportLegacyIdeaQueue(config)).code,'IDEA_QUEUE_REVIEW_REQUIRED');
  console.log('POSTGRES_IDEA_QUEUE_PASS: restricted read, private media relation and changed-row refusal');
}finally{await reader.end();await admin.end();}
