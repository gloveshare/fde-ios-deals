// 主入口：抓取 -> 识别限免 -> 去重 -> 推送 -> 更新状态与前端数据
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getEnabledRegions, REGIONS } from './regions.js';
import { detectDeals } from './appstore.js';
import { notifyAll, availableChannels, formatDealLine } from './notify.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const DEALS_FILE = path.join(DATA_DIR, 'deals.json');
const META_FILE = path.join(DATA_DIR, 'meta.json');

const MAX_DEALS = Number(process.env.MAX_DEALS) || 500; // 前端保留最近条数
// 每区价格基线保留上限：付费总榜+22个分类榜约 2000+ 款，留足余量
const MAX_PAID_SEEN = Number(process.env.MAX_PAID_SEEN) || 3000;
const NOTIFY_ON_FIRST_RUN = String(process.env.NOTIFY_ON_FIRST_RUN || 'false') === 'true';

async function readJSON(file, fallback) {
  try {
    const txt = await fs.readFile(file, 'utf8');
    return JSON.parse(txt);
  } catch {
    return fallback;
  }
}

async function writeJSON(file, obj) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function nowISO() {
  return new Date().toISOString();
}

async function main() {
  const startedAt = new Date();
  const regions = getEnabledRegions();
  console.log(`[${nowISO()}] 开始抓取，地区：${regions.map((r) => `${REGIONS[r].flag}${r}`).join(' ')}`);
  console.log('通知渠道：', availableChannels().join(', ') || '（未配置，仅生成数据）');

  const state = await readJSON(STATE_FILE, { paidSeen: {} });
  state.paidSeen = state.paidSeen || {};
  const isFirstRun = !state.initialized;

  const allDeals = [];
  const regionErrors = [];

  for (const region of regions) {
    try {
      const { deals, nextPaidSeen } = await detectDeals(region, state);
      state.paidSeen[region] = nextPaidSeen;
      console.log(`  ${REGIONS[region].flag} ${region}: 识别到 ${deals.length} 款限免`);
      allDeals.push(...deals);
    } catch (err) {
      console.error(`  ${region} 抓取失败：`, err.message);
      regionErrors.push({ region, error: err.message });
    }
  }

  // 载入历史已推送记录
  const dealsDoc = await readJSON(DEALS_FILE, { deals: [], updatedAt: null });
  const history = Array.isArray(dealsDoc.deals) ? dealsDoc.deals : [];
  const notifiedKey = new Set(
    history.filter((d) => d.notified).map((d) => `${d.region}:${d.id}`),
  );
  // 复用 state 里的 notified 集合更稳妥
  state.notified = state.notified || {};
  for (const k of Object.keys(state.notified)) notifiedKey.add(k);

  // 找出尚未推送过的限免
  const fresh = allDeals.filter((d) => {
    const key = `${d.region}:${d.id}`;
    if (notifiedKey.has(key)) return false;
    // 同一 App 在同一区，若历史存在且已记录为免费，也跳过
    return true;
  });

  // 首次运行是否推送
  const shouldNotify =
    fresh.length > 0 && (!isFirstRun || NOTIFY_ON_FIRST_RUN);

  let notifyResult = [];
  if (shouldNotify) {
    notifyResult = await notifyAll(fresh);
    for (const r of notifyResult) {
      const status = r.skipped ? '跳过(未配置)' : r.ok ? '成功' : `失败 ${r.error || r.status || ''}`;
      console.log(`  推送 ${r.channel}: ${status}`);
    }
  } else if (fresh.length && isFirstRun) {
    console.log('  首次运行建立基线，不推送（设置 NOTIFY_ON_FIRST_RUN=true 可推送）。');
  }

  // 更新已推送标记
  for (const d of allDeals) {
    state.notified[`${d.region}:${d.id}`] = true;
  }


  // 合并到前端数据（新限免置顶，保留历史）
  // 只保留前端真正需要的字段，避免数据文件膨胀
  const slim = (d) => ({
    id: d.id,
    name: d.name,
    artist: d.artist,
    icon: d.icon,
    url: d.url,
    region: d.region,
    originalPrice: d.originalPrice ?? null,
    originalPriceLabel: d.originalPriceLabel || '',
    rating: d.rating || 0,
    ratingCount: d.ratingCount || 0,
    genre: d.genre || d.category || '',
    foundAt: d.foundAt || nowISO(),
    notified: !!d.notified,
  });

  const merged = [
    ...allDeals.map((d) => slim({ ...d, foundAt: nowISO(), notified: shouldNotify })),
    ...history.map(slim),
  ];
  // 去重：region+id 保留最新
  const seen = new Set();
  const deduped = [];
  for (const d of merged) {
    const key = `${d.region}:${d.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(d);
  }
  const trimmed = deduped.slice(0, MAX_DEALS);

  // 裁剪已推送标记：只保留仍在展示范围内的，避免 state.json 无限增长
  const keepKeys = new Set(trimmed.map((d) => `${d.region}:${d.id}`));
  for (const k of Object.keys(state.notified)) {
    if (!keepKeys.has(k)) delete state.notified[k];
  }

  // 裁剪价格基线：每区按最近一次出现时间保留上限，避免无限增长
  for (const region of regions) {
    const entries = Object.entries(state.paidSeen[region] || {});
    if (entries.length > MAX_PAID_SEEN) {
      entries.sort(
        (a, b) =>
          new Date(b[1].lastSeen || 0).getTime() - new Date(a[1].lastSeen || 0).getTime(),
      );
      state.paidSeen[region] = Object.fromEntries(entries.slice(0, MAX_PAID_SEEN));
    }
  }

  const updatedAt = nowISO();
  await writeJSON(DEALS_FILE, {
    updatedAt,
    total: trimmed.length,
    deals: trimmed,
  });

  state.initialized = true;
  state.lastRun = {
    at: updatedAt,
    regions,
    found: allDeals.length,
    notified: shouldNotify ? fresh.length : 0,
    errors: regionErrors,
    channels: notifyResult.map((r) => ({
      channel: r.channel,
      ok: !!r.ok,
      skipped: !!r.skipped,
    })),
  };
  await writeJSON(STATE_FILE, state);

  await writeJSON(META_FILE, {
    updatedAt,
    regions: regions.map((r) => ({
      code: r,
      name: REGIONS[r].name,
      flag: REGIONS[r].flag,
    })),
    totalDeals: trimmed.length,
    lastRun: state.lastRun,
    siteUrl: process.env.SITE_URL || '',
  });

  console.log(
    `[${updatedAt}] 完成：本次新限免 ${fresh.length}，累计展示 ${trimmed.length} 条。耗时 ${(
      (Date.now() - startedAt.getTime()) /
      1000
    ).toFixed(1)}s`,
  );
  if (fresh.length) {
    for (const d of fresh) console.log('  + ' + formatDealLine(d));
  }
}

main().catch((err) => {
  console.error('运行出错：', err);
  process.exit(1);
});
