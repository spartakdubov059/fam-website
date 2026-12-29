"""Package a Git snapshot for the local YDB staging launcher. Never uploads."""
import io
import pathlib
import subprocess
import sys
import tarfile
import zipfile

if len(sys.argv) != 3:
    raise SystemExit("Usage: package-portable.py REVISION NEW_OUTPUT.zip")
root = pathlib.Path(__file__).resolve().parents[3]
revision, output = sys.argv[1:]
sha = subprocess.check_output(
    ["git", "rev-parse", "--verify", "--end-of-options", revision + "^{commit}"],
    cwd=root, text=True).strip()
archive = subprocess.check_output(
    ["git", "archive", sha, "ru-migration/app/backend", "ru-migration/app/web", "ru-migration/compat"], cwd=root)
with tarfile.open(fileobj=io.BytesIO(archive)) as source, open(output, "xb") as target, zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as result:
    for item in source:
        if not item.isfile():
            continue
        parts = pathlib.PurePosixPath(item.name).parts
        if any(part == "node_modules" or part.startswith(".env") for part in parts) or item.name.endswith((".key", ".pem", ".log")):
            continue
        result.writestr(item.name, source.extractfile(item).read())
    launcher = source.extractfile("ru-migration/compat/local-staging/portable-launch.command").read()
    info = zipfile.ZipInfo("Запустить Волна RU.command")
    info.external_attr = 0o100755 << 16
    result.writestr(info, launcher)
    result.writestr(".local-preview-revision", sha + "\n")
print("Prepared", output, "from", sha)
