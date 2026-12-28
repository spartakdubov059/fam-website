#!/usr/bin/env bash
# Disposable snapshots only. No generated code is run outside the offline container.
set -euo pipefail
out="${1:?output directory required}"
image='node@sha256:557e52a0fcb928ee113df7e1fb5d4f60c1341dbda53f55e3d815ca10807efdce'
verify() {
  local dir="$1" test="$2" log="$3" rc name
  name="qwen-paired-$$-$RANDOM"
  set +e
  timeout --kill-after=5s 90s docker run --name "$name" --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --user 65534:65534 --pids-limit 64 --memory 512m --cpus 1 --tmpfs /tmp:rw,noexec,nosuid,size=32m \
    -v "$dir:/work:ro" -w /work "$image" node --test --test-reporter=tap "$test" 2>&1 | head -c 65536 > "$log"
  rc=${PIPESTATUS[0]}
  docker stop --time 2 "$name" >/dev/null 2>&1 || true
  set -e
  # A zero exit alone is insufficient. Require a complete TAP summary.
  node --input-type=module - "$log" "$rc" <<'JSVERIFY'
import {readFileSync} from 'node:fs';
const text=readFileSync(process.argv[2],'utf8'), rc=Number(process.argv[3]);
const number=key=>{const matches=[...text.matchAll(new RegExp('^# '+key+' (\\d+)$','gm'))];return matches.length===1?Number(matches[0][1]):-1;};
const tests=number('tests'), pass=number('pass'), fail=number('fail');
if (Buffer.byteLength(text)>=65536 || tests<1 || pass<0 || fail<0 || pass+fail!==tests ||
    number('cancelled')!==0 || number('skipped')!==0 || number('todo')!==0) process.exit(2);
process.exit(rc===0 && fail===0 && pass===tests ? 0 : rc===1 && fail>0 ? 1 : 2);
JSVERIFY
}
mkdir -p "$out/qa"
while read -r n revision file test; do
  dir="$out/qa/$n"; mkdir -p "$dir"
  python3 scripts/experiments/qwen-search-paired-snapshot.py "$revision" "$file" "$test" "$dir"
  git show "$revision^:$file" > "$dir/$file"
  chmod -R a+rX "$dir"
  baseline=unverified; reference=unverified
  if verify "$dir" "$test" "$out/qa/$n-baseline.log"; then baseline=passed; else rc=$?; [[ "$rc" == 1 ]] && baseline=failed; fi
  git show "$revision:$file" > "$dir/$file"
  if verify "$dir" "$test" "$out/qa/$n-reference.log"; then reference=passed; else rc=$?; [[ "$rc" == 1 ]] && reference=failed; fi
  git show "$revision^:$file" > "$dir/$file"
  for arm in baseline linked; do
    candidate="$out/$n/$arm/candidate.mjs"; state=not_run
    if [[ "$baseline" == failed && "$reference" == passed && -s "$candidate" ]]; then
      cp "$candidate" "$dir/$file"
      if verify "$dir" "$test" "$out/qa/$n-$arm.log"; then
        # Compare test names and counts with the known-good historical control.
        if node --input-type=module - "$out/qa/$n-reference.log" "$out/qa/$n-$arm.log" <<'JSSIGN'
import {readFileSync} from 'node:fs';
const names=p=>[...readFileSync(p,'utf8').matchAll(/^ok \d+ - (.+)$/gm)].map(m=>m[1]);
const a=names(process.argv[2]), b=names(process.argv[3]);
process.exit(a.length>0 && JSON.stringify(a)===JSON.stringify(b) ? 0 : 1);
JSSIGN
        then state=passed; else state=unverified; fi
      else rc=$?; state=unverified; [[ "$rc" == 1 ]] && state=failed; fi
      git show "$revision^:$file" > "$dir/$file"
    fi
    printf '%s %s %s %s %s\n' "$n" "$arm" "$baseline" "$reference" "$state" >> "$out/qa/status.txt"
  done
done <<'CASES'
0 4bda02f547f9a2341dda015a456cd71c972614c3 scripts/fam-staff-workflow-health.mjs tests/security/fam-staff-workflow-health.test.mjs
1 215300a838584e525465977216ab62bd7edbdf7f scripts/fam-legal-publication-monitor.mjs tests/security/fam-legal-publication-monitor.test.mjs
CASES
node --input-type=module - "$out" <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const out=process.argv[2];
const rows=JSON.parse(readFileSync(join(out,'results.json'),'utf8'));
const status=readFileSync(join(out,'qa/status.txt'),'utf8').trim().split('\n').map(s=>s.split(' '));
for(const r of rows) {
  const s=status.find(([n,arm])=>Number(n)===r.case && arm===r.arm);
  if(!s) throw Error('missing_qa_status');
  r.baseline_test=s[2]; r.reference_test=s[3]; r.candidate_qa=s[4];
}
const summary=rows.map(({case:n,arm,state,requests,elapsed_ms,baseline_test,reference_test,candidate_qa,reused})=>
  ({case:n,arm,state,requests,elapsed_ms,baseline_test,reference_test,candidate_qa,reused:!!reused}));
writeFileSync(join(out,'summary.json'),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify(summary));
JS
