import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyEdits } from './qwen-search-paired-proof.mjs';
import { assertSafeModelMessages, redactModelSource } from '../local-model-input-safety.mjs';

export const revision='215300a838584e525465977216ab62bd7edbdf7f';
export const target='scripts/fam-legal-publication-monitor.mjs';
export const testFile='tests/security/fam-legal-publication-monitor.test.mjs';
export function extractFunction(source, declaration) {
  const start=source.indexOf(declaration);
  const end=source.indexOf('\n}',start);
  if(start<0 || end<0) throw Error('missing_function');
  return source.slice(start,end+2);
}
// SSE data may be split across network chunks. Ignore all non-content fields.
export function consumeEvent(line) {
  if(!line.startsWith('data: ')) return null;
  const data=line.slice(6).trim();
  if(data==='[DONE]') return {done:true};
  const item=JSON.parse(data);
  return {content: typeof item.choices?.[0]?.delta?.content==='string' ? item.choices[0].delta.content : '',
    predicted: Number.isSafeInteger(item.timings?.predicted_n) ? item.timings.predicted_n : null};
}
async function run(out) {
  mkdirSync(out,{recursive:true});
  const source=execFileSync('git',['show',revision+'^:'+target],{encoding:'utf8'});
  const excerpts=['export function parsePublicationIndex','export async function observeLegalPublications',
    'export async function recordLegalObservation'].map(d=>extractFunction(source,d));
  const messages=[{role:'system',content:'Return JSON only: {"edits":[{"old_text":"exact unique source","new_text":"replacement"}]}. At most three replacements, or an empty array if unable.'},
    {role:'user',content:JSON.stringify({task:'Reject publication links for other dates in parsing, pass the date when observing, and reject off-date IDs before recording. Preserve optional date behavior.',source:redactModelSource(excerpts.join('\n\n'))})}];
  assertSafeModelMessages(messages);
  const result={requests:1,state:'unverified',first_content_ms:null,elapsed_ms:0,output_chars:0,predicted_tokens:null};
  const start=Date.now(); let content='';
  try {
    const response=await fetch('http://127.0.0.1:8080/v1/chat/completions',{
      method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(60000),
      body:JSON.stringify({model:'qwen2.5-coder-7b',messages,temperature:0,seed:42,stream:true,max_tokens:600,
        response_format:{type:'json_schema',json_schema:{name:'bounded_edits',strict:true,schema:{type:'object',additionalProperties:false,
          properties:{edits:{type:'array',maxItems:3,items:{type:'object',additionalProperties:false,
          properties:{old_text:{type:'string'},new_text:{type:'string'}},required:['old_text','new_text']}}},required:['edits']}}}}),
    });
    if(!response.ok || !response.body) throw Error('response');
    const reader=response.body.getReader(), decoder=new TextDecoder(); let buffer='', done=false;
    while(!done) {
      const part=await reader.read();
      if(part.done) break;
      buffer+=decoder.decode(part.value,{stream:true});
      if(buffer.length>65536) throw Error('size');
      let newline;
      while((newline=buffer.indexOf('\n'))!==-1) {
        const event=consumeEvent(buffer.slice(0,newline).replace(/\r$/,'')); buffer=buffer.slice(newline+1);
        if(!event) continue;
        if(event.done) {done=true;break;}
        if(event.content) {
          if(result.first_content_ms===null) result.first_content_ms=Date.now()-start;
          content+=event.content; result.output_chars=content.length;
          if(content.length>16000) throw Error('size');
        }
        if(event.predicted!==null) result.predicted_tokens=event.predicted;
      }
    }
    await reader.cancel();
    if(!done) throw Error('incomplete');
    const candidate=applyEdits(source,JSON.parse(content));
    if(candidate) {writeFileSync(join(out,'candidate.mjs'),candidate);result.state='candidate';}
    else result.state='no_applicable_edit';
  } catch(error) {result.state=error?.name==='TimeoutError'?'timeout':'format_or_transport_failure';}
  result.elapsed_ms=Date.now()-start;
  writeFileSync(join(out,'diagnostic.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await run(process.argv[2]);
