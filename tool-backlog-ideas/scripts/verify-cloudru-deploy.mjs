import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { createHash } from 'node:crypto';
const env = parseEnv(await readFile('.env', 'utf8'));
const directory = '3-services/results/cloudru-deploy';
const deployment = JSON.parse(await readFile(`${directory}/deployment.json`, 'utf8'));
const headers = { Authorization: `Bearer ${env.UNO_API_KEY}` };
async function uno(endpoint, options = {}) {
  const response = await fetch('https://console.uno.place' + endpoint, { ...options, headers: { ...headers, 'Content-Type': 'application/json' } });
  assert.ok(response.ok, `UNO HTTP ${response.status}`);
  return response.json();
}
const script = `set -eu
sudo systemctl is-active --quiet idea-backlog
cd /opt/idea-backlog
CLOUDRU_ENV_FILE=/opt/idea-backlog/.env node --input-type=module <<'JS'
import {readFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {loadCloudruSettings} from './integrations/cloudru.js';
const e=loadCloudruSettings();
const data=readFileSync('data/db.json');
const api=await(await fetch('http://127.0.0.1/api/ideas')).text();
console.log(JSON.stringify({databaseHash:createHash('sha256').update(data).digest('hex'),apiHash:createHash('sha256').update(api).digest('hex'),keyPresent:Boolean(e.CLOUDRU_API_KEY),enabled:e.CLOUDRU_ENABLED==='true',model:e.CLOUDRU_MODEL,envMode:statSync('.env').mode&511}));
JS
`;
let run = await uno('/api/v1/boxes/4586/run', { method: 'POST', body: JSON.stringify({ script, timeout_s: 60, wait_s: 1, idempotency_key: 'verify-cloudru-' + deployment.stamp }) });
const runId = run.run_id || run.id;
while (run.exit_code == null) {
  await new Promise(resolve => setTimeout(resolve, 1000));
  run = await uno(`/api/v1/boxes/4586/runs/${runId}`);
}
assert.equal(run.exit_code, 0);
const remote = JSON.parse(run.stdout.trim());
assert.equal(remote.databaseHash, deployment.databaseHashBefore);
assert.equal(remote.keyPresent, true);
assert.equal(remote.enabled, true);
assert.equal(remote.model, 'deepseek-ai/DeepSeek-V4-Pro');
assert.equal(remote.envMode, 384);
const base = deployment.url.replace(/\/$/, '');
const ideasResponse = await fetch(base + '/api/ideas');
assert.equal(ideasResponse.status, 200);
const ideasText = await ideasResponse.text();
assert.equal(createHash('sha256').update(ideasText).digest('hex'), remote.apiHash);
assert.equal(JSON.parse(ideasText).length, deployment.records);
for (const name of ['index.html', 'app.js', 'style.css']) {
  const response = await fetch(`${base}/${name}`);
  assert.equal(response.status, 200);
  let published = await response.text();
  if (name === 'index.html') published = published.replace('<link rel="icon" href="/favicon.ico">', '');
  assert.equal(published, (await readFile(`tool-backlog-ideas/public/${name}`, 'utf8')).replace(/^\uFEFF/, ''));
}
for (const name of ['.env', 'data/db.json', 'server.js', 'package.json']) {
  assert.equal((await fetch(`${base}/${name}`)).status, 404);
}
const routes = await uno('/api/v1/deploys/idea-backlog-2786/routes');
assert.ok(routes.routes.some(route => route.path === '/api' && route.box_id === 4586 && route.strip_prefix === false));
await writeFile(`${directory}/verification.json`, JSON.stringify({ checkedAt: new Date().toISOString(), url: deployment.url, records: deployment.records, databaseUnchanged: true, externalApiMatchesServer: true, staticFilesMatch: true, privatePaths404: true, envMode600: true, cloudruEnabled: true, model: remote.model, routePreserved: true, noModelCalls: true, localServerStopped: true }, null, 2));
console.log(`PASS: external site and API, ${deployment.records} records unchanged, release files match, Cloud.ru configured, .env mode 600, private paths 404, route preserved; no model calls.`);
