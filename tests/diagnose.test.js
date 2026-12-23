import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { initDatabase } from '../src/db.js';
import {
  EXPECTED_ADAPTERS,
  getAdapterDirs,
  readSystemStatus,
  testLiveParser,
  reconcileAdapters,
} from '../src/diagnose.js';

describe('1688 Diagnostics & Observability Test Suite', () => {
  let tempRoot = null;
  let prevSrc;
  let prevDest;

  before(() => {
    const { sourceAdaptersDir } = getAdapterDirs();
    if (!fs.existsSync(sourceAdaptersDir)) {
      prevSrc = process.env.HUB_1688_ADAPTER_SRC;
      prevDest = process.env.HUB_1688_ADAPTER_DEST;
      tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), '1688-diag-test-'));
      const srcDir = path.join(tempRoot, 'src');
      const destDir = path.join(tempRoot, 'dest');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(destDir, { recursive: true });
      for (const file of EXPECTED_ADAPTERS) {
        const stub =
          file === 'auth.js'
            ? "registerSiteAuthCommands({ site: '1688' });\n"
            : file === 'shared.js'
              ? "export const SITE = '1688';\n"
              : `export const command = cli({ site: '1688', name: '${file}' });\n`;
        fs.writeFileSync(path.join(srcDir, file), stub, 'utf-8');
        fs.writeFileSync(path.join(destDir, file), stub, 'utf-8');
      }
      process.env.HUB_1688_ADAPTER_SRC = srcDir;
      process.env.HUB_1688_ADAPTER_DEST = destDir;
    }
  });

  after(() => {
    if (tempRoot) {
      if (prevSrc === undefined) delete process.env.HUB_1688_ADAPTER_SRC;
      else process.env.HUB_1688_ADAPTER_SRC = prevSrc;
      if (prevDest === undefined) delete process.env.HUB_1688_ADAPTER_DEST;
      else process.env.HUB_1688_ADAPTER_DEST = prevDest;
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('readSystemStatus reports environment, database stats, and adapter parity', () => {
    const db = initDatabase(':memory:');
    const status = readSystemStatus(db);

    assert.ok(status.timestamp);
    assert.ok(status.environment.nodeVersion);
    assert.equal(status.adapters.total, EXPECTED_ADAPTERS.length);
    assert.equal(status.adapters.synced, EXPECTED_ADAPTERS.length);
    assert.equal(status.adapters.outOfSyncCount, 0);
    assert.ok(status.sharedDeps);
    assert.equal(status.sharedDeps.siteAuthHealthy, true);
    assert.ok(status.taobaoAdapters);
    if (status.taobaoAdapters.available) {
      assert.ok(status.taobaoAdapters.total >= 16);
      assert.equal(status.taobaoAdapters.outOfSyncCount, 0);
    }
  });

  test('readSystemStatus surfaces Taobao adapter drift when runtime copy diverges', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-drift-test-'));
    const prevSrc = process.env.TAOBAO_ADAPTER_SRC;
    const prevDest = process.env.TAOBAO_ADAPTER_DEST;
    try {
      const tbSrc = path.join(tmpRoot, 'src');
      const tbDest = path.join(tmpRoot, 'dest');
      fs.mkdirSync(tbSrc, { recursive: true });
      fs.mkdirSync(tbDest, { recursive: true });
      fs.writeFileSync(path.join(tbSrc, 'orders.js'), '// v2\n', 'utf-8');
      fs.writeFileSync(path.join(tbDest, 'orders.js'), '// v1\n', 'utf-8');
      fs.writeFileSync(path.join(tbSrc, 'sample-gap.todo.js'), '// draft\n', 'utf-8');
      process.env.TAOBAO_ADAPTER_SRC = tbSrc;
      process.env.TAOBAO_ADAPTER_DEST = tbDest;

      const status = readSystemStatus(initDatabase(':memory:'));
      assert.equal(status.taobaoAdapters.available, true);
      assert.equal(status.taobaoAdapters.total, 1);
      assert.equal(status.taobaoAdapters.outOfSyncCount, 1);
      assert.deepEqual(status.taobaoAdapters.drafts, ['sample-gap.todo.js']);
      assert.equal(status.taobaoAdapters.details[0].inSync, false);
    } finally {
      if (prevSrc === undefined) delete process.env.TAOBAO_ADAPTER_SRC;
      else process.env.TAOBAO_ADAPTER_SRC = prevSrc;
      if (prevDest === undefined) delete process.env.TAOBAO_ADAPTER_DEST;
      else process.env.TAOBAO_ADAPTER_DEST = prevDest;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('testLiveParser produces comprehensive verification evidence', () => {
    const report = testLiveParser();

    assert.ok(report.testedAt);
    assert.ok(report.priceParserVerification.length >= 4);
    assert.ok(report.salesParserVerification.length >= 3);
    assert.ok(report.returnRateParserVerification.length >= 2);
    assert.ok(report.moqParserVerification.length >= 2);

    const chairPrice = report.priceParserVerification.find((p) => p.input.includes('27.50'));
    assert.equal(chairPrice.output.price_min, 27.5);

    const chairSales = report.salesParserVerification.find((s) => s.input.includes('1.4万'));
    assert.equal(chairSales.output.sales_value, 14000);
  });

  test('readSystemStatus surfaces missing shared site-auth dependency when auth.js imports it', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-dep-test-'));
    const savedSrc = process.env.HUB_1688_ADAPTER_SRC;
    const savedDest = process.env.HUB_1688_ADAPTER_DEST;
    try {
      const srcDir = path.join(tmpRoot, 'src', '1688');
      const destDir = path.join(tmpRoot, 'dest', '1688');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(destDir, { recursive: true });
      const authCode = "import { registerSiteAuthCommands } from '../_shared/site-auth.js';\nregisterSiteAuthCommands({ site: '1688' });\n";
      fs.writeFileSync(path.join(srcDir, 'auth.js'), authCode, 'utf-8');
      fs.writeFileSync(path.join(destDir, 'auth.js'), authCode, 'utf-8');
      process.env.HUB_1688_ADAPTER_SRC = srcDir;
      process.env.HUB_1688_ADAPTER_DEST = destDir;

      const status = readSystemStatus(initDatabase(':memory:'));
      assert.equal(status.sharedDeps.siteAuthRequired, true);
      assert.equal(status.sharedDeps.siteAuthExists, false);
      assert.equal(status.sharedDeps.siteAuthHealthy, false);
    } finally {
      if (savedSrc === undefined) delete process.env.HUB_1688_ADAPTER_SRC;
      else process.env.HUB_1688_ADAPTER_SRC = savedSrc;
      if (savedDest === undefined) delete process.env.HUB_1688_ADAPTER_DEST;
      else process.env.HUB_1688_ADAPTER_DEST = savedDest;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('reconcileAdapters synchronizes isolated temp dirs and restores missing _shared helper', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-test-'));
    const savedSrc = process.env.HUB_1688_ADAPTER_SRC;
    const savedDest = process.env.HUB_1688_ADAPTER_DEST;
    try {
      const srcDir = path.join(tmpRoot, 'src', '1688');
      const srcShared = path.join(tmpRoot, 'src', '_shared');
      const destDir = path.join(tmpRoot, 'dest', '1688');
      const destShared = path.join(tmpRoot, 'dest', '_shared');
      fs.mkdirSync(srcDir, { recursive: true });
      fs.mkdirSync(srcShared, { recursive: true });
      fs.mkdirSync(destDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'search.js'), '// search\n', 'utf-8');
      fs.writeFileSync(path.join(srcDir, 'search.test.js'), '// test\n', 'utf-8');
      fs.writeFileSync(path.join(srcShared, 'site-auth.js'), '// auth helper\n', 'utf-8');
      fs.writeFileSync(path.join(srcShared, 'site-auth.test.js'), '// helper test\n', 'utf-8');
      process.env.HUB_1688_ADAPTER_SRC = srcDir;
      process.env.HUB_1688_ADAPTER_DEST = destDir;

      const res = reconcileAdapters({ restartDaemon: false });
      assert.equal(res.action, 'reconcile');
      assert.equal(res.copiedCount, 1);
      assert.equal(res.sharedCopiedCount, 1);
      assert.equal(fs.existsSync(path.join(destDir, 'search.js')), true);
      assert.equal(fs.existsSync(path.join(destDir, 'search.test.js')), false);
      assert.equal(fs.existsSync(path.join(destShared, 'site-auth.js')), true);
      assert.equal(fs.existsSync(path.join(destShared, 'site-auth.test.js')), false);
    } finally {
      if (savedSrc === undefined) delete process.env.HUB_1688_ADAPTER_SRC;
      else process.env.HUB_1688_ADAPTER_SRC = savedSrc;
      if (savedDest === undefined) delete process.env.HUB_1688_ADAPTER_DEST;
      else process.env.HUB_1688_ADAPTER_DEST = savedDest;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
