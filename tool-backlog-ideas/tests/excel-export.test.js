import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readSheet } from 'read-excel-file/node';
import { unzipSync, strFromU8 } from 'fflate';
import { createApp } from '../server.js';
import { readIdeas, columns } from '../integrations/excel.js';
import { validate } from '../server.js';

test('Excel export preserves five fields, priority order, text safety and database; empty export is readable', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'excel-export-'));
  const file = path.join(directory, 'db.json');
  const entries = [
    { id: 'low', title: 'Низкий', description: '', benefit: 1, confidence: 10, effort: 3 },
    { id: 'high', title: '=1+1 & <идея>', description: 'Строка 1\r\nСтрока 2 <tag> & "текст"', benefit: 5, confidence: 80, effort: 0.5, assessment: { score: 7 } },
    { id: 'tie', title: 'Равный', description: '  пробелы  ', benefit: 5, confidence: 80, effort: 0.5 },
  ];
  let calls = 0;
  let app, server;
  async function start(ideas) {
    await writeFile(file, JSON.stringify({ ideas }));
    app = await createApp(file, { reviewer: async () => { calls++; } });
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    return `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() { await app.locals.closeAI(); await new Promise(resolve => server.close(resolve)); }
  try {
    let base = await start(entries);
    const before = await readFile(file, 'utf8');
    const response = await fetch(`${base}/api/export/excel`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    assert.match(response.headers.get('content-disposition'), /attachment;.*filename\*=UTF-8''/);
    const buffer = Buffer.from(await response.arrayBuffer());
    const rows = await readSheet(buffer, { trim: false });
    assert.deepEqual(rows[0], columns);
    assert.deepEqual(rows.slice(1), [entries[1], entries[2], entries[0]].map(i => [i.title, i.description || null, i.benefit, i.confidence, i.effort]));
    const parsed = await readIdeas(buffer, validate);
    assert.deepEqual(parsed.map(i => i.title), [entries[1].title, entries[2].title, entries[0].title]);
    const sheet = strFromU8(unzipSync(buffer)['xl/worksheets/sheet1.xml']);
    assert.ok(!sheet.includes('<f>'));
    assert.equal(await readFile(file, 'utf8'), before);
    assert.equal(calls, 0);
    await stop();
    base = await start([]);
    const empty = await fetch(`${base}/api/export/excel`);
    assert.deepEqual(await readSheet(Buffer.from(await empty.arrayBuffer())), [columns]);
  } finally {
    if (server?.listening) await stop();
    await rm(directory, { recursive: true, force: true });
  }
});
