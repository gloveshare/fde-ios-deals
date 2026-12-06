// iTunes / App Store 抓取与限免识别

import { REGIONS } from './regions.js';

const ITUNES = 'https://itunes.apple.com';
const FEED_LIMIT = Number(process.env.FEED_LIMIT) || 100;
// 每个地区并行抓取，失败可重试
const FETCH_TIMEOUT = Number(process.env.FETCH_TIMEOUT_MS) || 25000;
const BATCH_LOOKUP_MAX = 50;
// 监控的分类榜（iTunes RSS genre ID）。除总榜外，每个分类的付费榜也会纳入价格基线，
// 大幅扩大限免发现范围（只盯总榜时，绝大多数限免 App 根本不在监控范围内）。
// 参见 https://itunes.apple.com  RSS genre 编码；缺失的分类会自动跳过。
export const GENRES = [
  6000, // 商务
  6001, // 天气
  6002, // 工具
  6003, // 旅游
  6004, // 体育
  6005, // 社交
  6006, // 参考资料
  6007, // 效率
  6008, // 摄影与录像
  6009, // 新闻
  6010, // 导航
  6011, // 音乐
  6012, // 生活
  6013, // 健康健美
  6014, // 游戏
  6015, // 财务
  6016, // 娱乐
  6017, // 教育
  6018, // 图书
  6020, // 医疗
  6024, // 购物
  6027, // 图形与设计
];
// 分类榜抓取并发数，避免被 Apple 限流
const GENRE_CONCURRENCY = Number(process.env.GENRE_CONCURRENCY) || 4;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJSON(url, retries = 3) {
  let lastErr;
  for (let attempt = 0; attempt < retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
          Accept: 'application/json',
        },
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < retries - 1) await sleep(1000 * (attempt + 1));
    }
  }
  throw lastErr;
}

/** 解析 RSS 条目为标准化榜单项 */
function parseEntry(entry, region) {
  const id = entry?.id?.attributes?.['im:id'];
  if (!id) return null;
  const priceAttr = entry['im:price']?.attributes || {};
  const amount = Number(priceAttr.amount ?? NaN);
  const images = entry['im:image'] || [];
  // 取最大尺寸的图片
  const sorted = [...images].sort(
    (a, b) =>
      (Number(b?.attributes?.height) || 0) - (Number(a?.attributes?.height) || 0),
  );
  const icon = sorted[0]?.label || '';
  const appUrl =
    entry?.link?.find?.((l) => l?.attributes?.rel === 'alternate')?.attributes
      ?.href || entry?.id?.label || '';
  return {
    id,
    name: entry['im:name']?.label || '',
    artist: entry['im:artist']?.label || '',
    icon,
    price: Number.isFinite(amount) ? amount : null,
    priceLabel: entry['im:price']?.label || '',
    currency: priceAttr.currency || region.currency,
    url: appUrl,
    summary: (entry.summary?.label || '').slice(0, 600),
    releaseDate: entry['im:releaseDate']?.label || null,
    category: entry['category']?.attributes?.label || null,
    region: region.code,
  };
}

/** 抓取某地区某一榜单（paid/free，可带 genre 过滤） */
export async function fetchFeed(regionCode, kind, genre = null) {
  const region = REGIONS[regionCode];
  const genrePart = genre ? `/genre=${genre}` : '';
  const url = `${ITUNES}/${regionCode}/rss/top${kind}applications/limit=${FEED_LIMIT}${genrePart}/json`;
  const data = await fetchJSON(url);
  const entries = data?.feed?.entry || [];
  const arr = Array.isArray(entries) ? entries : [entries];
  return arr.map((e) => parseEntry(e, region)).filter(Boolean);
}

/** 带并发上限地并行执行任务 */
async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i).catch(() => null);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** 抓取付费总榜 + 各分类付费榜，合并去重（免费榜仍用总榜即可，限免最终会落到免费状态） */
export async function fetchPaidAll(regionCode) {
  const feeds = [
    fetchFeed(regionCode, 'paid'),
    ...GENRES.map((g) => fetchFeed(regionCode, 'paid', g)),
  ];
  const results = await mapPool(feeds, GENRE_CONCURRENCY, (p) => p);
  const merged = new Map();
  for (const list of results) {
    if (!list) continue; // 单个分类榜失败不影响整体
    for (const app of list) if (!merged.has(app.id)) merged.set(app.id, app);
  }
  return [...merged.values()];
}

/** 批量 lookup 获取最新价格/状态，返回 Map<trackId, appObj> */
export async function lookupApps(regionCode, ids) {
  const out = new Map();
  const unique = [...new Set(ids)].filter(Boolean);
  for (let i = 0; i < unique.length; i += BATCH_LOOKUP_MAX) {
    const chunk = unique.slice(i, i + BATCH_LOOKUP_MAX);
    const url = `${ITUNES}/lookup?id=${chunk.join(',')}&country=${regionCode}`;
    try {
      const data = await fetchJSON(url);
      for (const r of data?.results || []) {
        if (r.kind && r.kind !== 'software') continue;
        const price = Number(r.price);
        out.set(String(r.trackId), {
          id: String(r.trackId),
          name: r.trackName || '',
          artist: r.artistName || '',
          icon: r.artworkUrl512 || r.artworkUrl100 || '',
          price: Number.isFinite(price) ? price : null,
          priceLabel: r.formattedPrice || '',
          currency: r.currency || REGIONS[regionCode].currency,
          url: r.trackViewUrl || '',
          genre: r.primaryGenreName || '',
          rating: r.averageUserRating || 0,
          ratingCount: r.userRatingCount || 0,
          description: (r.description || '').slice(0, 800),
          version: r.version || '',
        });
      }
    } catch (err) {
      console.error(`  lookup 失败 ${regionCode} batch#${i}:`, err.message);
    }
    if (i + BATCH_LOOKUP_MAX < unique.length) await sleep(300);
  }
  return out;
}

/**
 * 检测限免。
 * 思路：读取历史状态 state.paidSeen[region] = { id: {price, name, ...} }
 * 之外再从当前付费榜 + 免费榜做对比。
 *
 * 判定为「限免」的条件（任一）：
 *  1. 该 App 之前在某区付费（记录在 paidSeen 中，价格 > 0），现在 lookup 价格 === 0。
 *  2. 该 App 出现在「降价/限免」类榜单（若有），或付费榜中价格降为 0。
 *
 * 返回 { deals: [...], nextPaidSeen: {...} }
 */
export async function detectDeals(regionCode, state) {
  const region = REGIONS[regionCode];
  const paidSeen = state.paidSeen?.[regionCode] || {};
  const deals = [];

  // 抓取付费（总榜+各分类榜）、免费两榜
  const [paid, free] = await Promise.all([
    fetchPaidAll(regionCode),
    fetchFeed(regionCode, 'free'),
  ]);

  const freeIds = new Set(free.map((a) => a.id));
  const paidIds = new Set(paid.map((a) => a.id));
  const seenIds = Object.keys(paidSeen);

  // 候选：历史上付费过的 App（当前不在付费榜内，可能变免费）
  const candidates = seenIds.filter((id) => !paidIds.has(id));

  // 同时观察：当前付费榜的 App 也记录价格，用于将来发现其变免费
  const nextPaidSeen = { ...paidSeen };
  for (const app of paid) {
    const prev = nextPaidSeen[app.id];
    if (!prev || prev.price !== app.price || !prev.name) {
      nextPaidSeen[app.id] = {
        id: app.id,
        name: app.name,
        artist: app.artist,
        price: app.price,
        priceLabel: app.priceLabel,
        currency: app.currency,
        lastSeen: new Date().toISOString(),
      };
    }
  }

  // 对候选做 lookup 确认当前价格
  if (candidates.length) {
    const looked = await lookupApps(regionCode, candidates);
    for (const id of candidates) {
      const info = looked.get(id);
      const prev = paidSeen[id];
      // 仍在售（有 info）且价格现在为 0 => 限免
      if (info && info.price === 0 && prev && prev.price > 0) {
        deals.push({
          ...info,
          region: regionCode,
          originalPrice: prev.price,
          originalPriceLabel: prev.priceLabel || formatPrice(prev.price, region),
          isFree: true,
          dealType: 'paid-to-free',
        });
        // 保留记录（避免重复推送由 notified 单独控制），但更新价格
        nextPaidSeen[id] = { ...prev, price: 0, lastSeen: new Date().toISOString() };
      } else if (info && info.price > 0) {
        // 仍在售但依然是付费：更新价格（可能是降价）
        nextPaidSeen[id] = {
          id,
          name: info.name || prev.name,
          artist: info.artist || prev.artist,
          price: info.price,
          priceLabel: info.priceLabel || prev.priceLabel,
          currency: info.currency || prev.currency,
          lastSeen: new Date().toISOString(),
        };
      } else if (!info) {
        // lookup 查不到（可能已下架/该区不可用）：从记录中移除
        delete nextPaidSeen[id];
      }
    }
  }

  // 交叉校验：历史上付费过、且当前出现在免费榜，也判为限免（lookup 失败兜底）
  for (const app of free) {
    if (!paidSeen[app.id]) continue;
    const prev = paidSeen[app.id];
    if (prev.price > 0 && !deals.some((d) => d.id === app.id)) {
      deals.push({
        ...app,
        price: 0,
        region: regionCode,
        originalPrice: prev.price,
        originalPriceLabel: prev.priceLabel || formatPrice(prev.price, region),
        isFree: true,
        dealType: 'paid-to-free',
      });
      nextPaidSeen[app.id] = { ...prev, price: 0, lastSeen: new Date().toISOString() };
    }
  }

  // 当前付费榜里出现 price===0 的（Apple 有时把限免短暂留在付费榜）也收进去
  for (const app of paid) {
    if (app.price === 0) {
      const prev = paidSeen[app.id];
      deals.push({
        ...app,
        region: regionCode,
        originalPrice: prev?.price || null,
        originalPriceLabel:
          prev?.priceLabel || (prev?.price ? formatPrice(prev.price, region) : ''),
        isFree: true,
        dealType: 'paid-to-free',
      });
    }
  }

  return { deals: dedupe(deals), nextPaidSeen };
}

function dedupe(arr) {
  const map = new Map();
  for (const a of arr) if (!map.has(a.id)) map.set(a.id, a);
  return [...map.values()];
}

export function formatPrice(amount, region) {
  if (amount == null) return '免费';
  const r = typeof region === 'string' ? REGIONS[region] : region;
  const sym = r?.currencySymbol || '';
  return `${sym}${amount.toFixed(2)}`;
}
