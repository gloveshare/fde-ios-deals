// 从 appstore-discounts (eyelly-wu) 的历史 RSS 快照回填限免/降价事件。
// RSS 条目格式：<title>App名</title> + <link href="https://appstore-discounts.eyelly.me/{region}/{id}?..."/>
//   + <summary>价格: ¥38.00 → 免费</summary> + <updated>ISO 时间</updated>
// 快照来源：该仓库 git 历史中 rss/*.xml 的每周版本（--before 抽取）。
// 结果合并进 data/deals.json（保留自己扫描发现的记录，去重 region:id）。

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REGIONS } from './regions.js';
import { lookupApps } from './appstore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEALS_FILE = path.join(ROOT, 'data', 'deals.json');

// 快照日期 -> 记录的发现时间（用快照日期当天中午 UTC，保证时间线上日期稳定）
const SNAPSHOTS = {
  '2026-11-02': '2026-11-02T12:00:00.000Z',
  '2026-11-09': '2026-11-09T12:00:00.000Z',
  '2026-11-16': '2026-11-16T12:00:00.000Z',
  '2026-11-23': '2026-11-23T12:00:00.000Z',
  '2026-11-27': '2026-11-27T12:00:00.000Z',
  '2026-11-30': '2026-11-30T12:00:00.000Z',
};

const MAX_DEALS = Number(process.env.MAX_DEALS) || 500;

function parsePriceToken(tok) {
  if (!tok) return null;
  const t = tok.trim().replace(/^[$¥€£]|HK\$\s?|NT\$/u, '').trim();
  if (/免[费費]|free|gratuit|gratis|ücretsiz/i.test(tok)) return 0;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** 解析 summary，如 "价格: ¥38.00 → 免费" / "Price: $2.99 → Free"。
 *  返回 { from, to }（数字金额；解析失败返回 null） */
function parseSummary(summary) {
  const arrow = summary.split(/→|->/);
  if (arrow.length < 2) return null;
  // 取第一段冒号后的价格（兼容 "价格:"、"Price:"、"xx Membership:" 等）
  const fromPart = arrow[0].split(/：|:/).pop();
  const toPart = arrow[1].split(/[（(\[]/)[0];
  const from = parsePriceToken(fromPart);
  const to = parsePriceToken(toPart);
  if (from == null || to == null) return null;
  return { from, to };
}

function currencySymbol(region) {
  return REGIONS[region]?.currencySymbol || '';
}

/** 解析一份 RSS 快照文本，返回降价事件列表 */
export function parseRssSnapshot(xml, region) {
  const events = [];
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) || [];
  for (const e of entries) {
    const link = e.match(
      new RegExp(`<link href="https://appstore-discounts\\.eyelly\\.me/${region}/(\\d+)`),
    );
    if (!link) continue; // 欢迎语/统计报告等非 App 条目
    const appid = link[1];
    const title = (e.match(/<title[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/title>/) || [])[1] || '';
    const summary = (e.match(/<summary[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/summary>/) || [])[1] || '';
    const updated = (e.match(/<updated>([^<]+)<\/updated>/) || [])[1] || '';
    const prices = parseSummary(summary);
    if (!prices) continue;
    events.push({
      id: appid,
      name: title.trim(),
      region,
      priceFrom: prices.from,
      priceTo: prices.to,
      updated,
      summary,
    });
  }
  return events;
}

/** 读取本地快照目录（data/rss-backfill/YYYY-MM-DD_{region}.xml），合并生成回填数据 */
export async function collectBackfillEvents() {
  const dir = path.join(ROOT, 'data', 'rss-backfill');
  let files = [];
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  const byKey = new Map(); // region:id -> 最早的事件
  for (const f of files) {
    const m = f.match(/^(\d{4}-\d{2}-\d{2})_([a-z]{2})\.xml$/);
    if (!m) continue;
    const [, date, region] = m;
    if (!REGIONS[region]) continue;
    const xml = await fs.readFile(path.join(dir, f), 'utf8');
    for (const ev of parseRssSnapshot(xml, region)) {
      const key = `${ev.region}:${ev.id}`;
      const foundAt = SNAPSHOTS[date] || `${date}T12:00:00.000Z`;
      // 同一 App 多次降价：保留最早一次进入时间线的记录
      if (!byKey.has(key) || foundAt < byKey.get(key).foundAt) {
        byKey.set(key, {
          id: ev.id,
          name: ev.name,
          artist: '',
          icon: '',
          url: '',
          region: ev.region,
          originalPrice: ev.priceFrom > 0 ? ev.priceFrom : null,
          originalPriceLabel: '',
          price: ev.priceTo,
          dealType: ev.priceTo === 0 ? 'paid-to-free' : 'price-drop',
          foundAt,
          source: 'backfill',
          sourceUpdated: ev.updated,
        });
      }
    }
  }
  return [...byKey.values()];
}

/** 用 iTunes lookup 补全 App 信息（图标/作者/链接/评分），并验证价格 */
export async function enrichWithLookup(events, region) {
  const ids = [...new Set(events.filter((e) => e.region === region).map((e) => e.id))];
  if (!ids.length) return events;
  const looked = await lookupApps(region, ids);
  for (const ev of events) {
    if (ev.region !== region) continue;
    const info = looked.get(ev.id);
    if (!info) continue; // 已下架：保留 RSS 里的基础信息
    ev.name = info.name || ev.name;
    ev.artist = info.artist || '';
    ev.icon = info.icon || '';
    ev.url = info.url || '';
    ev.rating = info.rating || 0;
    ev.ratingCount = info.ratingCount || 0;
    ev.genre = info.genre || '';
    // 当前真实价格：如果已回升（lookup 价格 > 记录的降价后价格），标记已结束
    ev.currentPrice = info.price;
    ev.ended = info.price != null && ev.priceTo != null && info.price > ev.priceTo;
  }
  return events;
}

export function slimDeal(d) {
  return {
    id: d.id,
    name: d.name,
    artist: d.artist,
    icon: d.icon,
    url: d.url,
    region: d.region,
    originalPrice: d.originalPrice ?? null,
    originalPriceLabel: d.originalPriceLabel || '',
    price: d.price ?? null,
    dealType: d.dealType || 'paid-to-free',
    rating: d.rating || 0,
    ratingCount: d.ratingCount || 0,
    genre: d.genre || '',
    foundAt: d.foundAt,
    ended: !!d.ended,
    source: d.source || 'scan',
  };
}

// 独立执行：node scripts/backfill.js [快照目录]
async function main() {
  const started = Date.now();
  console.log('[backfill] 开始回填历史限免数据…');
  const events = await collectBackfillEvents();
  if (!events.length) {
    console.log('[backfill] 未找到快照数据（data/rss-backfill/*.xml），跳过');
    return;
  }
  console.log(`[backfill] 解析到 ${events.length} 条历史降价事件`);

  const regions = [...new Set(events.map((e) => e.region))];
  for (const r of regions) {
    await enrichWithLookup(events, r);
    const ok = events.filter((e) => e.region === r && e.icon).length;
    console.log(`  ${REGIONS[r]?.flag || ''}${r}: ${events.filter((e) => e.region === r).length} 条，补全 ${ok} 条`);
  }

  // 合并进 deals.json：回填数据与扫描数据按 region:id 去重，扫描优先
  const dealsDoc = JSON.parse(await fs.readFile(DEALS_FILE, 'utf8').catch(() => '{}'));
  const existing = Array.isArray(dealsDoc.deals) ? dealsDoc.deals : [];
  const seen = new Set(existing.map((d) => `${d.region}:${d.id}`));
  const merged = [
    ...existing,
    ...events
      .filter((e) => !seen.has(`${e.region}:${e.id}`))
      .map(slimDeal),
  ].slice(0, MAX_DEALS);

  const updatedAt = new Date().toISOString();
  await fs.writeFile(
    DEALS_FILE,
    JSON.stringify({ updatedAt, total: merged.length, deals: merged }, null, 2) + '\n',
    'utf8',
  );
  console.log(
    `[backfill] 完成：回填 ${merged.length - existing.length} 条，总计 ${merged.length} 条。耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
}

import { pathToFileURL } from 'node:url';

const invokedDirectly =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error('[backfill] 出错：', err);
    process.exit(1);
  });
}
