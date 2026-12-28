"""Create a clean upload ZIP from a Git revision. Never uploads anything."""
import io
import pathlib
import subprocess
import sys
import tarfile
import zipfile

if len(sys.argv) != 3:
    raise SystemExit("Usage: python3 package.py REVISION NEW_OUTPUT.zip")
revision, output = sys.argv[1:]
root = pathlib.Path(__file__).resolve().parents[3]
sha = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", revision + "^{commit}"], cwd=root, text=True).strip()
paths = ["ru-migration/app/backend", "ru-migration/app/web", "ru-migration/deploy/synthetic-preview"]
archive = subprocess.check_output(["git", "archive", sha, *paths], cwd=root)
with tarfile.open(fileobj=io.BytesIO(archive)) as source, open(output, "xb") as target, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as result:
    for item in source:
        if not item.isfile():
            continue
        name = item.name.removeprefix("ru-migration/")
        parts = pathlib.PurePosixPath(name).parts
        if any(p in ("node_modules", "test", ".git") or p.startswith(".env") for p in parts) or name.endswith((".pem", ".key", ".log")):
            continue
        if name == "deploy/synthetic-preview/Dockerfile":
            name = "Dockerfile"
        if name == "deploy/synthetic-preview/start-local.command":
            name = "start-local.command"
        info = zipfile.ZipInfo(name)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = (0o100755 if name == "start-local.command" else 0o100644) << 16
        result.writestr(info, source.extractfile(item).read())
print("Prepared", output, "from", sha)
