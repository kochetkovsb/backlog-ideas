import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
const env = parseEnv(await readFile('.env', 'utf8'));
const directory = '3-services/results/cloudru-deploy';
const form = new FormData();
form.set('slug', 'idea-backlog-2786');
form.set('routing', 'strict');
for (const name of ['index.html', 'app.js', 'style.css']) {
  form.append('files', new Blob([await readFile(`tool-backlog-ideas/public/${name}`)]), name);
}
const response = await fetch('https://console.uno.place/api/v1/deploy', {
  method: 'POST', headers: { Authorization: `Bearer ${env.UNO_API_KEY}` }, body: form,
});
if (!response.ok) throw new Error(`Static publication failed: HTTP ${response.status}`);
const result = await response.json();
await writeFile(`${directory}/static-deployment.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
