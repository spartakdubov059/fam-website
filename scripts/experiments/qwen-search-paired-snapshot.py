"""Copy only the trusted historical module dependency closure into a fresh directory."""
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath

revision, target, test, output = sys.argv[1:]
root = Path(output)
(root / target).parent.mkdir(parents=True, exist_ok=True)
pattern = re.compile(r'''(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)["'](\.[^"'\n]+)["']''')
allowed = re.compile(r'^(?:scripts/|tests/security/|supabase/functions/_shared/)[A-Za-z0-9_./-]+\.mjs$')

def blob(ref, path):
    return subprocess.check_output(['git', 'show', ref + ':' + path], stderr=subprocess.DEVNULL)

def resolve(path, relative):
    import posixpath
    result = posixpath.normpath(posixpath.join(str(PurePosixPath(path).parent), relative))
    if not allowed.fullmatch(result) or '..' in PurePosixPath(result).parts:
        raise ValueError('unsupported_dependency: ' + result)
    return result

pending = [(test, revision), (target, revision + '^'), (target, revision)]
seen, total = set(), 0
while pending:
    path, ref = pending.pop()
    if (path, ref) in seen:
        continue
    if not allowed.fullmatch(path) or len(seen) >= 100:
        raise ValueError('snapshot_limit')
    data = blob(ref, path)
    total += len(data)
    if total > 2_000_000:
        raise ValueError('snapshot_limit')
    seen.add((path, ref))
    # The target is installed separately for baseline and reference. All other
    # files come from the parent, except the trusted historical test itself.
    if path != target:
        destination = root / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
    for match in pattern.finditer(data.decode('utf-8')):
        dep = resolve(path, match.group(1))
        if dep != target:
            pending.append((dep, revision + '^'))
