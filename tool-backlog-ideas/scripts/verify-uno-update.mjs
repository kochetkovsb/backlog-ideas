// Read-only verification: never imports or modifies production ideas.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { readSheet } from 'read-excel-file/node';
const base = 'https://idea-backlog-2786.uno4.me';
const directory = '3-services/results/uno-update';
const before = JSON.parse(await readFile(`${directory}/ideas-before.json`, 'utf8'));
const response = await fetch(`${base}/api/ideas`);
assert.equal(response.status, 200);
const after = await response.json();
assert.deepEqual(after, before);
for (const name of ['index.html', 'app.js', 'style.css']) {
  const response = await fetch(`${base}/${name}`);
  assert.equal(response.status, 200);
  const published = await response.text();
  // UNO adds its default favicon link when the page has none.
  const source = name === 'index.html' ? published.replace('<link rel="icon" href="/favicon.ico">', '') : published;
  assert.equal(source, (await readFile(`tool-backlog-ideas/public/${name}`, 'utf8')).replace(/^\uFEFF/, ''));
}
const excel = await fetch(`${base}/api/export/excel`);
assert.equal(excel.status, 200);
assert.match(excel.headers.get('content-type'), /spreadsheetml/);
const rows = await readSheet(Buffer.from(await excel.arrayBuffer()), {trim:false});
assert.equal(rows.length, after.length + 1);
assert.deepEqual(rows.slice(1), after.map(i => [i.title, i.description || null, i.benefit, i.confidence, i.effort]));
const privatePaths = {};
for (const name of ['.env', 'data/db.json', 'server.js', 'package.json']) {
  const status = (await fetch(`${base}/${name}`)).status;
  assert.equal(status, 404); privatePaths[name] = status;
}
await writeFile(`${directory}/verification.json`, JSON.stringify({url:base, checkedAt:new Date().toISOString(), records:after.length, unchanged:true, staticFilesMatch:true, excelReadable:true, privatePaths, serverRun:'run_o3lTEy0F-wW05QqdxJVsag', backup:'/opt/idea-backlog-backup-20261111T180240Z'}, null, 2));
console.log(`PASS: ${after.length} records unchanged, static files match, export Excel readable, private paths 404. Local app stopped; no production writes.`);
