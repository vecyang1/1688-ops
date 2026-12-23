/**
 * 1688 对账与可观测性诊断器 (Diagnostic & Observability Engine)
 * 遵循“能读、能试、能调”三大铁律，严禁模拟假算法，直连真实解析器与数据库
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { getStats, DEFAULT_DB_PATH } from './db.js';
import {
  parsePriceText,
  parseSales,
  parseReturnRate,
  parseMoq,
  cleanText,
  extractOfferId,
} from './extractor.js';

export function getAdapterDirs() {
  const homeDir = process.env.HOME || os.homedir();
  return {
    sourceAdaptersDir:
      process.env.HUB_1688_ADAPTER_SRC ||
      path.resolve(homeDir, 'Documents/A-coding/opencli-fork/clis/1688'),
    installedAdaptersDir:
      process.env.HUB_1688_ADAPTER_DEST ||
      path.resolve(homeDir, '.opencli/clis/1688'),
  };
}

export function getTaobaoAdapterDirs() {
  const homeDir = process.env.HOME || os.homedir();
  return {
    sourceAdaptersDir:
      process.env.TAOBAO_ADAPTER_SRC ||
      path.resolve(homeDir, 'Documents/A-coding/opencli-plugin-taobao/clis/taobao'),
    installedAdaptersDir:
      process.env.TAOBAO_ADAPTER_DEST ||
      path.resolve(homeDir, '.opencli/clis/taobao'),
  };
}

function computeFileHash(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 12);
}

export const EXPECTED_ADAPTERS = [
  'search.js',
  'item.js',
  'store.js',
  'assets.js',
  'download.js',
  'auth.js',
  'cart.js',
  'orders.js',
  'image-search.js',
  'reviews.js',
  'shop-items.js',
  'fee.js',
  'suggest.js',
  'similar.js',
  'factory-search.js',
  'shared.js',
];

/**
 * 1. 能读：读取当前运行态环境、认证、数据真理与适配器版本
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {object}
 */
export function readSystemStatus(db) {
  const {
    sourceAdaptersDir: SOURCE_ADAPTERS_DIR,
    installedAdaptersDir: INSTALLED_ADAPTERS_DIR,
  } = getAdapterDirs();
  const dbPath = db ? DEFAULT_DB_PATH : null;
  const dbExists = dbPath ? fs.existsSync(dbPath) : false;
  const dbStats = db ? getStats(db) : null;
  const dbSizeBytes = dbExists ? fs.statSync(dbPath).size : 0;

  // 检查适配器同步状态
  const adapters = EXPECTED_ADAPTERS;

  const adapterCheck = adapters.map((name) => {
    const srcPath = path.join(SOURCE_ADAPTERS_DIR, name);
    const destPath = path.join(INSTALLED_ADAPTERS_DIR, name);
    const srcHash = computeFileHash(srcPath);
    const destHash = computeFileHash(destPath);
    const inSync = Boolean(srcHash && destHash && srcHash === destHash);
    return {
      adapter: name,
      inSync,
      srcHash,
      destHash,
    };
  });

  const outOfSyncCount = adapterCheck.filter((a) => !a.inSync).length;
  const srcSharedSiteAuthPath = path.resolve(SOURCE_ADAPTERS_DIR, '..', '_shared', 'site-auth.js');
  const installedSharedSiteAuthPath = path.resolve(INSTALLED_ADAPTERS_DIR, '..', '_shared', 'site-auth.js');
  const sharedSiteAuthExists = fs.existsSync(installedSharedSiteAuthPath);
  const sharedAuthRequired = fs.existsSync(path.join(INSTALLED_ADAPTERS_DIR, 'auth.js'))
    ? fs.readFileSync(path.join(INSTALLED_ADAPTERS_DIR, 'auth.js'), 'utf-8').includes('../_shared/site-auth.js')
    : false;
  const sharedDeps = {
    siteAuthRequired: sharedAuthRequired,
    siteAuthExists: sharedSiteAuthExists,
    siteAuthHealthy: !sharedAuthRequired || sharedSiteAuthExists,
    sourcePath: fs.existsSync(srcSharedSiteAuthPath) ? srcSharedSiteAuthPath : null,
    installedPath: installedSharedSiteAuthPath,
  };

  // 检查 Taobao 适配器同步状态 (若本地源码与运行区均存在)
  const {
    sourceAdaptersDir: TAOBAO_SRC_DIR,
    installedAdaptersDir: TAOBAO_DEST_DIR,
  } = getTaobaoAdapterDirs();
  const taobaoAvailable = fs.existsSync(TAOBAO_SRC_DIR) && fs.existsSync(TAOBAO_DEST_DIR);
  let taobaoAdapters;
  if (taobaoAvailable) {
    const allEntries = fs.readdirSync(TAOBAO_SRC_DIR);
    const tbFiles = allEntries.filter((f) => /^[A-Za-z0-9_-]+\.js$/.test(f));
    const tbDrafts = allEntries.filter((f) => f.endsWith('.todo.js'));
    const tbDetails = tbFiles.map((name) => {
      const srcHash = computeFileHash(path.join(TAOBAO_SRC_DIR, name));
      const destHash = computeFileHash(path.join(TAOBAO_DEST_DIR, name));
      return {
        adapter: name,
        inSync: Boolean(srcHash && destHash && srcHash === destHash),
        srcHash,
        destHash,
      };
    });
    const tbOutOfSync = tbDetails.filter((a) => !a.inSync).length;
    taobaoAdapters = {
      available: true,
      sourceDir: TAOBAO_SRC_DIR,
      installedDir: TAOBAO_DEST_DIR,
      total: tbDetails.length,
      synced: tbDetails.length - tbOutOfSync,
      outOfSyncCount: tbOutOfSync,
      drafts: tbDrafts,
      details: tbDetails,
    };
  } else {
    taobaoAdapters = {
      available: false,
      sourceDir: TAOBAO_SRC_DIR,
      installedDir: TAOBAO_DEST_DIR,
      total: 0,
      synced: 0,
      outOfSyncCount: 0,
      drafts: [],
      details: [],
    };
  }

  // 尝试检查 opencli 状态
  let cliVersion = 'unknown';
  try {
    cliVersion = execFileSync('opencli', ['--version'], { encoding: 'utf-8' }).trim();
  } catch {}

  return {
    timestamp: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      opencliVersion: cliVersion,
      sourceAdaptersDir: SOURCE_ADAPTERS_DIR,
      installedAdaptersDir: INSTALLED_ADAPTERS_DIR,
    },
    database: {
      path: dbPath,
      exists: dbExists,
      sizeBytes: dbSizeBytes,
      stats: dbStats,
    },
    adapters: {
      total: adapters.length,
      synced: adapters.length - outOfSyncCount,
      outOfSyncCount,
      details: adapterCheck,
    },
    sharedDeps,
    taobaoAdapters,
  };
}

/**
 * 2. 能试：使用真实生产解析函数现场测试样本，给出白盒推导对账证据
 * @param {object} samples
 * @returns {object}
 */
export function testLiveParser(samples = {}) {
  const defaultSamples = {
    priceCases: [
      '¥16.00-183.00',
      '¥ 27.50',
      '12.5~35.0',
      '38% 回头率 90天最低价 2026新款 ￥45.00',
      '折叠椅月亮椅 2026 便携款',
    ],
    salesCases: [
      '全网1.4万+件',
      '月销500+件',
      '已售3800',
      '销量 9999+',
    ],
    returnRateCases: [
      '回头率 38%',
      '复购率42.5%',
      '暂无复购',
    ],
    moqCases: [
      '1件起批',
      '100套起订',
      '拿样价格',
    ],
  };

  const activeSamples = { ...defaultSamples, ...samples };

  const priceResults = activeSamples.priceCases.map((input) => ({
    input,
    output: parsePriceText(input),
  }));

  const salesResults = activeSamples.salesCases.map((input) => ({
    input,
    output: parseSales(input),
  }));

  const returnRateResults = activeSamples.returnRateCases.map((input) => ({
    input,
    output: parseReturnRate(input),
  }));

  const moqResults = activeSamples.moqCases.map((input) => ({
    input,
    output: parseMoq(input),
  }));

  return {
    testedAt: new Date().toISOString(),
    priceParserVerification: priceResults,
    salesParserVerification: salesResults,
    returnRateParserVerification: returnRateResults,
    moqParserVerification: moqResults,
  };
}

/**
 * 3. 能调：调校与对齐适配器，从真实源头覆盖到 OpenCLI 运行区
 * @returns {object}
 */
export function reconcileAdapters(options = {}) {
  const { restartDaemon = true } = options;
  const {
    sourceAdaptersDir: SOURCE_ADAPTERS_DIR,
    installedAdaptersDir: INSTALLED_ADAPTERS_DIR,
  } = getAdapterDirs();
  if (!fs.existsSync(SOURCE_ADAPTERS_DIR)) {
    throw new Error(`Source adapters dir not found: ${SOURCE_ADAPTERS_DIR}`);
  }

  if (!fs.existsSync(INSTALLED_ADAPTERS_DIR)) {
    fs.mkdirSync(INSTALLED_ADAPTERS_DIR, { recursive: true });
  }

  const files = fs.readdirSync(SOURCE_ADAPTERS_DIR).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));
  let copiedCount = 0;

  for (const f of files) {
    const src = path.join(SOURCE_ADAPTERS_DIR, f);
    const dest = path.join(INSTALLED_ADAPTERS_DIR, f);
    fs.copyFileSync(src, dest);
    copiedCount++;
  }

  // 若运行态缺失 ../_shared/site-auth.js，从同级源码 _shared 补齐非测试模块，避免 auth.js 加载失败
  let sharedCopiedCount = 0;
  const srcSharedDir = path.resolve(SOURCE_ADAPTERS_DIR, '..', '_shared');
  const destSharedDir = path.resolve(INSTALLED_ADAPTERS_DIR, '..', '_shared');
  const destSiteAuth = path.join(destSharedDir, 'site-auth.js');
  if (fs.existsSync(path.join(srcSharedDir, 'site-auth.js')) && !fs.existsSync(destSiteAuth)) {
    fs.mkdirSync(destSharedDir, { recursive: true });
    for (const f of fs.readdirSync(srcSharedDir).filter((name) => name.endsWith('.js') && !name.endsWith('.test.js'))) {
      fs.copyFileSync(path.join(srcSharedDir, f), path.join(destSharedDir, f));
      sharedCopiedCount++;
    }
  }

  // 重新检查 OpenCLI daemon
  let daemonReceipt = 'Daemon restart skipped by option';
  if (restartDaemon) {
    try {
      execFileSync('opencli', ['daemon', 'restart'], { encoding: 'utf-8' });
      daemonReceipt = 'Daemon restarted successfully';
    } catch (err) {
      daemonReceipt = `Daemon restart skipped: ${err.message}`;
    }
  }

  return {
    action: 'reconcile',
    copiedCount,
    sharedCopiedCount,
    source: SOURCE_ADAPTERS_DIR,
    destination: INSTALLED_ADAPTERS_DIR,
    daemonReceipt,
  };
}
