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

revision=215300a838584e525465977216ab62bd7edbdf7f
file=scripts/fam-legal-publication-monitor.mjs
test=tests/security/fam-legal-publication-monitor.test.mjs
dir="$out/qa"
mkdir -p "$dir"
python3 scripts/experiments/qwen-search-paired-snapshot.py "$revision" "$file" "$test" "$dir"
git show "$revision^:$file" > "$dir/$file"
chmod -R a+rX "$dir"
baseline=unverified; reference=unverified; candidate=not_run
if verify "$dir" "$test" "$out/baseline.tap"; then baseline=passed; else rc=$?; [[ "$rc" == 1 ]] && baseline=failed; fi
git show "$revision:$file" > "$dir/$file"
if verify "$dir" "$test" "$out/reference.tap"; then reference=passed; else rc=$?; [[ "$rc" == 1 ]] && reference=failed; fi
if [[ "$baseline" == failed && "$reference" == passed && -s "$out/candidate.mjs" ]]; then
  cp "$out/candidate.mjs" "$dir/$file"
  if verify "$dir" "$test" "$out/candidate.tap"; then
    if node --input-type=module - "$out/reference.tap" "$out/candidate.tap" <<'JS'
import {readFileSync} from 'node:fs';
const names=p=>[...readFileSync(p,'utf8').matchAll(/^ok \d+ - (.+)$/gm)].map(m=>m[1]);
const a=names(process.argv[2]), b=names(process.argv[3]);
process.exit(a.length>0 && JSON.stringify(a)===JSON.stringify(b) ? 0 : 1);
JS
    then candidate=passed; else candidate=unverified; fi
  else rc=$?; candidate=unverified; [[ "$rc" == 1 ]] && candidate=failed; fi
fi
printf '{"baseline":"%s","reference":"%s","candidate_qa":"%s"}\n' "$baseline" "$reference" "$candidate"
