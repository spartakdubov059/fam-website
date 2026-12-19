import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { createPostgresAgentIdeaReader, exportLegacyAgentIdeas } from './agent-idea-source-export.mjs';
import { legacyAgentIdeaReviewDigest } from './agent-idea-migration.mjs';
if(process.env.FAM_RU_SYNTHETIC_POSTGRES!=='1')throw Error('Disposable PostgreSQL only');
const base={host:'127.0.0.1',port:55432,database:'synthetic_famru'};
const admin=new pg.Pool({...base,user:'postgres',password:'synthetic-local-only'});
const reader=new pg.Pool({...base,user:'synthetic_idea_reader',password:'synthetic-idea-only'});
const school='synthetic-school',reviewer=randomUUID(),id=randomUUID();
const row={id,title:'Синтетическая идея',summary:'Синтетическое описание предложения.',benefit:null,complexity:'small',
  risk:'low',evidence_kind:'hypothesis',evidence_summary:null,status:'approved',proposed_by:'fam_growth_agent',
  reviewed_by:reviewer,reviewed_at:'2026-11-20T11:00:00.654321Z',decision_note:'Synthetic review',
  created_at:'2026-11-20T10:00:00.123456Z',updated_at:'2026-11-20T11:00:00.654321Z',
  school_id:school,report_date:'2026-11-20',agent_rule_key:'synthetic_rule'};
try {
  await admin.query(`CREATE SCHEMA IF NOT EXISTS private;
    CREATE TABLE public.schools(id text PRIMARY KEY);
    CREATE TABLE private.fam_agent_ideas(id uuid PRIMARY KEY,title text,summary text,benefit text,complexity text,risk text,
      evidence_kind text,evidence_summary text,status text,proposed_by text,reviewed_by uuid,reviewed_at timestamptz,
      decision_note text,created_at timestamptz,updated_at timestamptz,school_id text,report_date date,agent_rule_key text);
    CREATE ROLE synthetic_idea_reader LOGIN PASSWORD 'synthetic-idea-only';
    GRANT USAGE ON SCHEMA private TO synthetic_idea_reader;
    GRANT SELECT ON private.fam_agent_ideas,public.schools TO synthetic_idea_reader;
    GRANT SELECT(id,school_id) ON public.profiles TO synthetic_idea_reader;`);
  await admin.query('INSERT INTO public.schools VALUES($1)',[school]);
  // Use an existing synthetic profile from the restricted audit fixture.
  await admin.query('INSERT INTO public.profiles(id,school_id,email) VALUES($1,$2,$3)',[reviewer,school,'synthetic-idea@example.invalid']);
  const values=Object.values(row);
  await admin.query('INSERT INTO private.fam_agent_ideas(id,title,summary,benefit,complexity,risk,evidence_kind,evidence_summary,status,proposed_by,reviewed_by,reviewed_at,decision_note,created_at,updated_at,school_id,report_date,agent_rule_key) VALUES('+values.map((_,i)=>'$'+(i+1)).join(',')+')',values);
  await assert.rejects(reader.query('UPDATE private.fam_agent_ideas SET title=NULL'));
  await assert.rejects(reader.query('SELECT email FROM public.profiles'));
  const config={snapshotReader:createPostgresAgentIdeaReader(reader),linkedProfiles:[{user_id:reviewer,school_id:school}],
    reviewManifest:[{source_id:id,source_sha256:legacyAgentIdeaReviewDigest(row),decision:'retain',reason_code:null}]};
  const result=await exportLegacyAgentIdeas(config);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.mapping.rows[0].source_updated_at,row.updated_at);
  await admin.query("UPDATE private.fam_agent_ideas SET title='Изменённая идея' WHERE id=$1",[id]);
  assert.equal((await exportLegacyAgentIdeas(config)).code,'AGENT_IDEA_REVIEW_CONTENT_MISMATCH');
  console.log('POSTGRES_AGENT_IDEA_SOURCE_PASS: restricted read, reviewed digest and changed-content refusal');
} finally { await reader.end(); await admin.end(); }
