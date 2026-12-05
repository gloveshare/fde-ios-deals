// App Store 地区定义
// path: 用于 apps.apple.com 跳转的校区路径
export const REGIONS = {
  cn: {
    code: 'cn',
    name: '中国区',
    flag: '🇨🇳',
    path: 'cn',
    currency: 'CNY',
    currencySymbol: '¥',
    freeLabel: '获取',
  },
  hk: {
    code: 'hk',
    name: '港区',
    flag: '🇭🇰',
    path: 'hk',
    currency: 'HKD',
    currencySymbol: 'HK$',
    freeLabel: '取得',
  },
  us: {
    code: 'us',
    name: '美区',
    flag: '🇺🇸',
    path: 'us',
    currency: 'USD',
    currencySymbol: '$',
    freeLabel: 'Get',
  },
};

// 默认启用的地区（可用环境变量 APP_REGIONS 覆盖，例如 "cn,us"）
export const DEFAULT_REGIONS = ['cn', 'hk', 'us'];

export function getEnabledRegions() {
  const raw = process.env.APP_REGIONS;
  if (!raw || !raw.trim()) return DEFAULT_REGIONS;
  const list = raw
    .split(',')
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean)
    .filter((r) => REGIONS[r]);
  return list.length ? list : DEFAULT_REGIONS;
}
