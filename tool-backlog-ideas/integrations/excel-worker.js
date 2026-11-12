import { parentPort, workerData } from 'node:worker_threads';
import { readSheet } from 'read-excel-file/node';
import { unzipSync, zipSync } from 'fflate';

try {
  let total = 0;
  let count = 0;
  const files = unzipSync(new Uint8Array(workerData), { filter(entry) {
    total += entry.originalSize; count++;
    if (count > 128 || entry.originalSize > 8 * 1024 * 1024 || total > 16 * 1024 * 1024) throw new Error('Workbook too large');
    return true;
  } });
  // Repack validated bytes so inconsistent local ZIP headers cannot bypass limits.
  const safeBuffer = Buffer.from(zipSync(files, { level: 0 }));
  const rows = await readSheet(safeBuffer, { sheet: 1 });
  parentPort.postMessage({ rows });
} catch {
  parentPort.postMessage({ error: 'Invalid workbook' });
}
