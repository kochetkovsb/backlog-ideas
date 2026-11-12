// Prepare an update payload locally. This script makes no network requests.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
const release = 'excel-import-export-20261111';
const directory = '3-services/results/uno-update';
await mkdir(directory, { recursive: true });
const files = ['server.js', 'ai-review.js', 'package.json', 'package-lock.json',
  'integrations/excel.js', 'integrations/excel-worker.js', 'integrations/excel-export.js'];
const encoded = await Promise.all(files.map(async name => [name, (await readFile(`tool-backlog-ideas/${name}`)).toString('base64')]));
const archive = gzipSync(Buffer.from(JSON.stringify(encoded))).toString('base64');
const script = `set -eu
root=/opt/idea-backlog
stamp=$(date -u +%Y%m%dT%H%M%SZ)
stage=/opt/idea-backlog-stage-$stamp
backup=/opt/idea-backlog-backup-$stamp
sudo test -f "$root/data/db.json"
sudo mkdir -p "$stage" "$backup"
sudo chmod 700 "$backup"
sudo chown uno:uno "$stage"
python3 - "$stage" <<'PY'
import base64,gzip,json,pathlib,sys
root=pathlib.Path(sys.argv[1])
for name,encoded in json.loads(gzip.decompress(base64.b64decode('${archive}'))):
    target=root/name
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_bytes(base64.b64decode(encoded))
PY
cd "$stage"
npm ci --omit=dev --no-audit --no-fund
node --check server.js
sudo systemctl stop idea-backlog
trap 'sudo systemctl start idea-backlog' EXIT
sudo cp -a "$root/data" "$backup/data"
sudo python3 - "$root" "$backup" <<'PY'
import pathlib,shutil,sys
root,backup=map(pathlib.Path,sys.argv[1:])
for name in ${JSON.stringify(files)}:
    source=root/name
    if source.exists():
        target=backup/name
        target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copy2(source,target)
PY
sudo mv "$root/node_modules" "$backup/node_modules"
rollback() {
  sudo systemctl stop idea-backlog || true
  sudo python3 - "$root" "$backup" <<'PY'
import pathlib,shutil,sys
root,backup=map(pathlib.Path,sys.argv[1:])
for name in ${JSON.stringify(files)}:
    source=backup/name
    if source.exists():
        target=root/name
        target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copy2(source,target)
PY
  if [ -d "$root/node_modules" ]; then sudo mv "$root/node_modules" "$stage/failed-node_modules"; fi
  sudo mv "$backup/node_modules" "$root/node_modules"
  sudo systemctl start idea-backlog
}
trap rollback EXIT
sudo python3 - "$stage" "$root" <<'PY'
import pathlib,shutil,sys
stage,root=map(pathlib.Path,sys.argv[1:])
for name in ${JSON.stringify(files)}:
    target=root/name
    target.parent.mkdir(parents=True,exist_ok=True)
    shutil.copy2(stage/name,target)
PY
sudo mv "$stage/node_modules" "$root/node_modules"
sudo chown -R uno:uno "$root/integrations"
sudo systemctl start idea-backlog
sudo systemctl is-active idea-backlog
for attempt in 1 2 3 4 5; do
  if curl -fsS http://127.0.0.1/api/export/excel -o "$stage/export-check.xlsx"; then break; fi
  sleep 1
done
test -s "$stage/export-check.xlsx"
curl -fsS http://127.0.0.1/api/ideas | python3 -c 'import json,sys; print("Saved ideas:",len(json.load(sys.stdin)))'
trap - EXIT
printf 'Backup directory: %s\\n' "$backup"
`;
await writeFile(`${directory}/update-run.json`, JSON.stringify({ script, timeout_s: 600, wait_s: 1, idempotency_key: release }));
console.log(`Prepared ${directory}/update-run.json; ${files.length} code files; no data or secrets included.`);
