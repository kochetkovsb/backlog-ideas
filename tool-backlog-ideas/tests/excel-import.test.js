import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createApp } from '../server.js';
import { columns } from '../integrations/excel.js';

export function workbook(rows) {
  const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const ns = 'http://schemas.openxmlformats.org/';
  const main = ns + 'spreadsheetml/2006/main';
  const rel = ns + 'officeDocument/2006/relationships';
  const files = {
    '[Content_Types].xml': `<Types xmlns="${ns}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${ns}package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Идеи" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${ns}package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData>${[columns, ...rows].map((row, i) => `<row r="${i + 1}">${row.map((value, j) => { const ref = `${String.fromCharCode(65 + j)}${i + 1}`; return typeof value === 'number' ? `<c r="${ref}"><v>${value}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${escape(value ?? '')}</t></is></c>`; }).join('')}</row>`).join('')}</sheetData></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])));
}

test('Excel merge is atomic, idempotent, preserves absent ideas and never requests AI', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'excel-import-'));
  const file = path.join(directory, 'db.json');
  const initial = { ideas: [
    { id: 'existing', title: 'Стенд', description: 'Старое', benefit: 1, confidence: 50, effort: 1, assessment: { score: 8 } },
    { id: 'keep', title: 'Сохранить', description: '', benefit: 2, confidence: 70, effort: 3, assessment: { score: 7 } },
  ] };
  await writeFile(file, JSON.stringify(initial));
  let aiCalls = 0;
  const app = await createApp(file, { reviewer: async () => { aiCalls++; } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const upload = body => fetch(`${base}/api/import/excel`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body });
  const list = async () => (await fetch(`${base}/api/ideas`)).json();
  try {
    const data = workbook([['Стенд', 'Новое', 5, 80, 2], ['Новая', '<script>text</script>', 4, 70, 3]]);
    assert.deepEqual(await (await upload(data)).json(), { added: 1, updated: 1, unchanged: 0 });
    let ideas = await list();
    assert.equal(ideas.length, 3);
    assert.equal(ideas.find(i => i.title === 'Стенд').id, 'existing');
    assert.equal(ideas.find(i => i.id === 'existing').assessment, undefined);
    assert.deepEqual(ideas.find(i => i.id === 'keep').assessment, { score: 7 });
    const saved = await readFile(file, 'utf8');
    assert.deepEqual(await (await upload(data)).json(), { added: 0, updated: 0, unchanged: 2 });
    assert.equal(await readFile(file, 'utf8'), saved);
    for (const bad of [workbook([['Корректная', '', 3, 50, 1], ['Ошибка', '', 4, 50, 0]]), workbook([['Повтор', '', 3, 50, 1], ['повтор', '', 3, 50, 1]]), workbook([]), Buffer.from('not excel')]) {
      const response = await upload(bad);
      assert.equal(response.status, 400);
      assert.ok((await response.json()).message);
      assert.equal(await readFile(file, 'utf8'), saved);
    }
    assert.equal((await upload(Buffer.alloc(1024 * 1024 + 1))).status, 413);
    const oversizedArchive = zipSync({ 'huge.xml': new Uint8Array(9 * 1024 * 1024) });
    assert.equal((await upload(oversizedArchive)).status, 400);
    assert.equal(await readFile(file, 'utf8'), saved);
    assert.equal(aiCalls, 0);
  } finally {
    await app.locals.closeAI();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
