import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSnapshot, prepareSearch, legacyRank, searchRelated } from './test-link-search.mjs';
import { redactModelSource, assertSafeModelMessages } from '../local-model-input-safety.mjs';

// Frozen historical tasks. The model sees only the parent snapshot, never the answer.
export const cases = [
  { revision:'4bda02f547f9a2341dda015a456cd71c972614c3', file:'scripts/fam-staff-workflow-health.mjs',
    test:'tests/security/fam-staff-workflow-health.test.mjs', query:'surface recurring staff failures',
    task:'Report recurring staff workflow failures only when the same failed step recurs after a successful run. Preserve unknown when evidence is unavailable.' },
  { revision:'215300a838584e525465977216ab62bd7edbdf7f', file:'scripts/fam-legal-publication-monitor.mjs',
    test:'tests/security/fam-legal-publication-monitor.test.mjs', query:'reject off-date publication links',
    task:'Reject publication links for other dates when collecting an index and before recording it. Preserve the existing optional date behavior of parsePublicationIndex.' },
];
const git = args => execFileSync('git', args, { maxBuffer: 128 * 1024 * 1024 });
export function applyEdits(source, response) {
  if (!response || !Array.isArray(response.edits) || !response.edits.length || response.edits.length > 3) return null;
  let result = source;
  for (const edit of response.edits) {
    if (!edit || typeof edit.old_text !== 'string' || typeof edit.new_text !== 'string' ||
        edit.old_text.length < 8 || edit.old_text.length > 1800 || edit.new_text.length > 1800 ||
        edit.old_text === edit.new_text ||
        /\b(?:process|globalThis|require|eval|Function|Deno|Bun|fetch|WebAssembly)\b|\bimport\s*\(|node:|child_process/.test(edit.new_text)) return null;
    const at = result.indexOf(edit.old_text);
    if (at < 0 || result.indexOf(edit.old_text, at + 1) !== -1) return null;
    result = result.slice(0,at) + edit.new_text + result.slice(at + edit.old_text.length);
  }
  return result === source ? null : result;
}
export function selectContexts(snapshot, entry) {
  const index = prepareSearch(snapshot.files);
  const baseline = legacyRank(index, entry.query + ' ' + entry.file).find(row => row.score > 0)?.path;
  const linked = searchRelated(index, entry.file, entry.query, 1).suggestions[0]?.path;
  return { baseline, linked };
}
async function main() {
  const out = process.argv[2];
  const dry = process.argv[3] === '--dry-run';
  if (!out) throw Error('output_required');
  mkdirSync(out, { recursive:true });
  const results = [];
  for (const [i, entry] of cases.entries()) {
    const snapshot = loadSnapshot(entry.revision + '^');
    const contexts = selectContexts(snapshot, entry);
    const source = snapshot.files.get(entry.file);
    if (typeof source !== 'string' || source.length > 14000) throw Error('invalid_source');
    for (const arm of ['baseline','linked']) {
      const testPath = contexts[arm], test = snapshot.files.get(testPath);
      if (!testPath || typeof test !== 'string') throw Error('missing_context');
      const dir = join(out, String(i), arm); mkdirSync(dir, {recursive:true});
      const row = {case:i, arm, selected_test:testPath, requests:0, state:'not_run', elapsed_ms:0};
      const messages = [
        {role:'system', content:'Return only JSON with edits, an array of at most 3 exact unique old_text/new_text replacements in the source. Never edit tests or other files. Return an empty array if unable.'},
        {role:'user', content:JSON.stringify({task:entry.task, path:entry.file,
          source:redactModelSource(source), related_test:redactModelSource(test.slice(0,6000))})},
      ];
      try { assertSafeModelMessages(messages); } catch { row.state='unsafe_context'; results.push(row); continue; }
      const previousArm = arm === 'linked' && contexts.baseline === contexts.linked;
      if (!dry && previousArm) {
        const prior = results.find(r => r.case === i && r.arm === 'baseline');
        row.state = prior.state; row.elapsed_ms = prior.elapsed_ms; row.reused = true;
        if (prior.state === 'candidate') copyFileSync(join(out,String(i),'baseline','candidate.mjs'),join(dir,'candidate.mjs'));
      } else if (!dry) {
        const start = Date.now(); row.requests=1;
        try {
          const response = await fetch('http://127.0.0.1:8080/v1/chat/completions', {
            method:'POST', headers:{'content-type':'application/json'}, signal:AbortSignal.timeout(120000),
            body:JSON.stringify({model:'qwen2.5-coder-7b',messages,temperature:0,seed:42,stream:false,max_tokens:900,
              response_format:{type:'json_schema',json_schema:{name:'bounded_edits',strict:true,schema:{type:'object',additionalProperties:false,
                properties:{edits:{type:'array',maxItems:3,items:{type:'object',additionalProperties:false,
                  properties:{old_text:{type:'string'},new_text:{type:'string'}},required:['old_text','new_text']}}},required:['edits']}}}}),
          });
          if (!response.ok) throw Error('inference_http');
          const body = await response.json();
          const content = body?.choices?.[0]?.message?.content;
          if (typeof content !== 'string' || content.length > 16000) throw Error('invalid_response');
          const candidate = applyEdits(source, JSON.parse(content));
          if (!candidate) row.state='no_applicable_edit';
          else { writeFileSync(join(dir,'candidate.mjs'),candidate); row.state='candidate'; }
        } catch (error) { row.state=error?.name === 'TimeoutError' ? 'timeout' : 'inference_or_format_failed'; }
        row.elapsed_ms=Date.now()-start;
      }
      results.push(row);
    }
  }
  writeFileSync(join(out,'results.json'),JSON.stringify(results,null,2)+'\n');
  console.log(JSON.stringify({cases:cases.length,arms:results.map(({case:caseId,arm,state,requests})=>({case:caseId,arm,state,requests}))}));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
