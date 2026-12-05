// 多通知渠道：Bark / PushDeer / 飞书(Lark) / 通用 Webhook
// 全部通过环境变量配置，未配置的渠道自动跳过。

import { REGIONS } from './regions.js';

const FETCH_TIMEOUT = 15000;

function fmtOriginal(deal) {
  const r = REGIONS[deal.region];
  if (deal.originalPriceLabel) return deal.originalPriceLabel;
  if (deal.originalPrice) return `${r.currencySymbol}${deal.originalPrice.toFixed(2)}`;
  return '付费';
}

function regionLabel(code) {
  const r = REGIONS[code];
  return r ? `${r.flag} ${r.name}` : code;
}

export function formatDealLine(deal) {
  return `${regionLabel(deal.region)} 原价 ${fmtOriginal(deal)} · ${deal.name}${
    deal.artist ? `（${deal.artist}）` : ''
  }`;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// ---------- Bark ----------
// BARK_URL 例：https://api.day.app/YOUR_KEY  或自建 https://your.domain/YOUR_KEY
async function sendBark(deals) {
  const base = (process.env.BARK_URL || '').trim().replace(/\/+$/, '');
  if (!base) return { skipped: true, channel: 'Bark' };
  const group = process.env.BARK_GROUP || 'iOS 限免';
  const sound = process.env.BARK_SOUND || 'bell';
  const results = [];
  for (const part of chunk(deals, 8)) {
    const title = `🎁 iOS 限免 · ${part.length} 款`;
    const body = part.map(formatDealLine).join('\n');
    const payload = {
      title,
      body,
      group,
      sound,
      url: process.env.SITE_URL || '',
      icon: part[0]?.icon || undefined,
    };
    // Bark 支持 POST 到 key 根路径（v2），也兼容 GET
    const res = await postJSON(base, payload);
    results.push(res);
  }
  return { channel: 'Bark', ok: results.every((r) => r.ok), results };
}

// ---------- PushDeer ----------
// PUSHDEER_URL 例：https://api2.pushdeer.com/message/push ；PUSHDEER_KEY 为推送 key
async function sendPushDeer(deals) {
  const url = (process.env.PUSHDEER_URL || '').trim();
  const key = (process.env.PUSHDEER_KEY || '').trim();
  if (!url || !key) return { skipped: true, channel: 'PushDeer' };
  const results = [];
  for (const part of chunk(deals, 8)) {
    const text = part
      .map((d) => `### ${regionLabel(d.region)} ${d.name}\n原价 ${fmtOriginal(d)} · [前往 App Store](${d.url})`)
      .join('\n\n');
    const params = new URLSearchParams({
      pushkey: key,
      text: `🎁 iOS 限免 · ${part.length} 款`,
      desp: text,
      type: 'markdown',
    });
    const res = await postForm(url, params);
    results.push(res);
  }
  return { channel: 'PushDeer', ok: results.every((r) => r.ok), results };
}

// ---------- 飞书 / Lark Webhook ----------
// FEISHU_WEBHOOK 例：https://open.feishu.cn/open-apis/bot/v2/hook/xxxx
async function sendFeishu(deals) {
  const url = (process.env.FEISHU_WEBHOOK || '').trim();
  if (!url) return { skipped: true, channel: '飞书' };
  const results = [];
  for (const part of chunk(deals, 10)) {
    const elements = [];
    elements.push({
      tag: 'div',
      text: { tag: 'lark_md', content: `**发现 ${part.length} 款 iOS 限免**` },
    });
    for (const d of part) {
      elements.push({
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `${regionLabel(d.region)} · [${d.name}](${d.url})  \n原价 ~~${fmtOriginal(d)}~~ → **免费**${d.artist ? ` · ${d.artist}` : ''}`,
        },
      });
      elements.push({ tag: 'hr' });
    }
    if (process.env.SITE_URL) {
      elements.push({
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: '查看全部限免' },
            type: 'primary',
            url: process.env.SITE_URL,
          },
        ],
      });
    }
    const payload = {
      msg_type: 'interactive',
      card: {
        config: { wide_screen_mode: true },
        header: {
          template: 'red',
          title: { tag: 'plain_text', content: '🎁 iOS 限免推送' },
        },
        elements,
      },
    };
    const res = await postJSON(url, payload);
    results.push(res);
  }
  return { channel: '飞书', ok: results.every((r) => r.ok), results };
}

// ---------- 通用 Webhook（自定义 JSON）----------
async function sendWebhook(deals) {
  const url = (process.env.WEBHOOK_URL || '').trim();
  if (!url) return { skipped: true, channel: 'Webhook' };
  const payload = {
    text: `🎁 iOS 限免 · ${deals.length} 款`,
    deals: deals.map((d) => ({
      region: d.region,
      name: d.name,
      artist: d.artist,
      originalPrice: d.originalPrice,
      originalPriceLabel: fmtOriginal(d),
      url: d.url,
      icon: d.icon,
    })),
  };
  const res = await postJSON(url, payload);
  return { channel: 'Webhook', ok: res.ok, results: [res] };
}

// ---------- 工具函数 ----------
async function commonFetch(url, init) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, body: text.slice(0, 300) };
  } catch (err) {
    return { ok: false, status: 0, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function postJSON(url, obj) {
  return commonFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj),
  });
}

async function postForm(url, params) {
  return commonFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
}

// 可用渠道探测，供 README / 日志展示
export function availableChannels() {
  const list = [];
  if (process.env.BARK_URL) list.push('Bark');
  if (process.env.PUSHDEER_URL && process.env.PUSHDEER_KEY) list.push('PushDeer');
  if (process.env.FEISHU_WEBHOOK) list.push('飞书');
  if (process.env.WEBHOOK_URL) list.push('Webhook');
  return list;
}

/** 向所有已配置渠道推送，返回汇总结果 */
export async function notifyAll(deals) {
  if (!deals.length) return [];
  const senders = [sendBark, sendPushDeer, sendFeishu, sendWebhook];
  const settled = await Promise.allSettled(senders.map((fn) => fn(deals)));
  return settled.map((s, i) => {
    if (s.status === 'fulfilled') return s.value;
    return { channel: senders[i].name, ok: false, error: String(s.reason) };
  });
}
