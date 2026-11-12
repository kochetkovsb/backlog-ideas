// Deployment helper: reads the local course key without logging it.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const course = fileURLToPath(new URL('../../', import.meta.url));
process.loadEnvFile(`${course}/.env`);
const key = process.env.UNO_API_KEY;
if (!key) throw new Error('UNO_API_KEY is empty');
const [method = 'GET', endpoint = '/api/v1/agent/context', input] = process.argv.slice(2);
const body = input ? (await readFile(input, 'utf8')).replace(/^\uFEFF/, '') : undefined;
const response = await fetch(`https://console.uno.place${endpoint}`, {
  method, headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body,
});
const result = await response.text();
function safe(value) {
  if (typeof value === 'string') return value.split(key).join('[REDACTED]');
  if (Array.isArray(value)) return value.map(safe);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, /^(api_key|token|password|private_key|secret|access_token)$/i.test(name) ? '[REDACTED]' : safe(item)]));
  return value;
}
console.log(`HTTP ${response.status}`);
try { console.log(JSON.stringify(safe(JSON.parse(result)), null, 2)); }
catch { console.log(result.split(key).join('[REDACTED]')); }
if (!response.ok) process.exitCode = 1;
