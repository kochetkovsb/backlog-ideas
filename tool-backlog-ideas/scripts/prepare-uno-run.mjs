import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const output = path.resolve('2-web-app/results/uno-deploy');
const files = [
  ['tool-backlog-ideas/server.js', '/opt/idea-backlog/server.js'],
  ['tool-backlog-ideas/ai-review.js', '/opt/idea-backlog/ai-review.js'],
  ['tool-backlog-ideas/package.json', '/opt/idea-backlog/package.json'],
  ['tool-backlog-ideas/package-lock.json', '/opt/idea-backlog/package-lock.json'],
  [`${output}/db-initial-copy.json`, '/opt/idea-backlog/data/db.json'],
  [`${output}/idea-backlog.service`, '/etc/systemd/system/idea-backlog.service'],
];
const encoded = [];
for (const [source, destination] of files) encoded.push([destination, (await readFile(source)).toString('base64')]);
const script = `set -eu
sudo mkdir -p /opt/idea-backlog/data
if ! command -v node >/dev/null || [ "$(node -p 'Number(process.versions.node.split(".")[0])')" -lt 24 ]; then
  cd /tmp
  curl -fsS https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt -o node24-SHASUMS256.txt
  case "$(uname -m)" in x86_64) node_arch=x64;; aarch64) node_arch=arm64;; *) exit 1;; esac
  node_archive=$(awk -v suffix="linux-$node_arch.tar.xz" '$2 ~ suffix"$" {print $2;exit}' node24-SHASUMS256.txt)
  test -n "$node_archive"
  curl -fsS "https://nodejs.org/dist/latest-v24.x/$node_archive" -o "$node_archive"
  awk -v target="$node_archive" '$2 == target' node24-SHASUMS256.txt | sha256sum -c -
  sudo tar -xJf "$node_archive" -C /usr/local --strip-components=1
  sudo ln -sf /usr/local/bin/node /usr/bin/node
fi
sudo python3 - <<'PY'
import base64, pathlib
files = ${JSON.stringify(encoded)}
for destination, data in files:
    target = pathlib.Path(destination)
    if destination.endswith('/data/db.json') and target.exists():
        raise RuntimeError('Existing server data: refusing overwrite')
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(base64.b64decode(data))
PY
sudo chown -R uno:uno /opt/idea-backlog
cd /opt/idea-backlog
npm ci --omit=dev --no-audit --no-fund
sudo systemctl daemon-reload
sudo systemctl enable --now idea-backlog
sudo systemctl is-active idea-backlog
node --version
curl -fsS http://127.0.0.1/api/ideas | python3 -c 'import json,sys; print("Saved ideas:",len(json.load(sys.stdin)))'
`;
await writeFile(`${output}/install-run.json`, JSON.stringify({ script, timeout_s: 600, wait_s: 1, idempotency_key: 'idea-backlog-install-20261111-v1' }));
console.log('Install payload prepared: code, copy of ideas, service; no credentials.');
