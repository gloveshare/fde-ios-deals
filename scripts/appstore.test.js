// 限免识别逻辑的确定性测试（不依赖网络，mock 抓取结果）
import assert from 'node:assert';
import { detectDeals } from './appstore.js';

// 手动替换内部依赖：通过构造一个假的 state，并 monkey-patch global.fetch
const realFetch = global.fetch;

function mockFetch(routes) {
  global.fetch = async (url) => {
    for (const [match, body] of routes) {
      if (url.includes(match)) {
        return { ok: true, status: 200, json: async () => body, text: async () => '' };
      }
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
}

function entry(id, name, amount) {
  return {
    'im:name': { label: name },
    'im:image': [{ label: 'icon.png', attributes: { height: '100' } }],
    'im:price': { label: amount === 0 ? '获取' : `$${amount}`, attributes: { amount: String(amount), currency: 'USD' } },
    'im:artist': { label: 'Test Dev' },
    id: { label: `https://apps.apple.com/us/app/x/id${id}`, attributes: { 'im:id': String(id), 'im:bundleId': 'x' } },
    link: [{ attributes: { rel: 'alternate', href: `https://apps.apple.com/us/app/x/id${id}` } }],
    summary: { label: 'desc' },
    'im:releaseDate': { label: '2020-01-01' },
  };
}

async function testPaidToFree() {
  // 付费榜现在：只有 222；免费榜有 111
  // 历史付费记录：111(曾 $2.99), 333(已下架)
  mockFetch([
    ['/us/rss/toppaidapplications/', { feed: { entry: [entry(222, 'Still Paid', 4.99)] } }],
    ['/us/rss/topfreeapplications/', { feed: { entry: [entry(111, 'Now Free', 0)] } }],
    [
      '/lookup?id=111,333&country=us',
      {
        resultCount: 1,
        results: [
          { kind: 'software', trackId: 111, trackName: 'Now Free', artistName: 'Test Dev', price: 0, formattedPrice: '免费', currency: 'USD', trackViewUrl: 'u', artworkUrl100: 'i' },
        ],
      },
    ],
  ]);

  const state = {
    paidSeen: {
      us: {
        111: { id: '111', name: 'Now Free', price: 2.99, priceLabel: '$2.99', currency: 'USD' },
        222: { id: '222', name: 'Still Paid', price: 4.99, priceLabel: '$4.99', currency: 'USD' },
        333: { id: '333', name: 'Gone', price: 1.99, priceLabel: '$1.99', currency: 'USD' },
      },
    },
  };

  const { deals, nextPaidSeen } = await detectDeals('us', state);

  assert.strictEqual(deals.length, 1, '应只识别出 1 款限免');
  assert.strictEqual(deals[0].id, '111', '限免 App 应为 111');
  assert.strictEqual(deals[0].originalPrice, 2.99, '原价应为 2.99');
  assert.strictEqual(deals[0].dealType, 'paid-to-free');
  // 333 已下架应从记录移除
  assert.strictEqual(nextPaidSeen['333'], undefined, '已下架 App 应移除');
  // 222 仍付费，记录保留
  assert.ok(nextPaidSeen['222'], '仍付费的 App 应保留记录');

  console.log('✅ paid-to-free 识别正确');
}

async function testNoFalsePositive() {
  // 仍是付费的不能被误判
  mockFetch([
    ['/us/rss/toppaidapplications/', { feed: { entry: [entry(222, 'Still Paid', 4.99), entry(444, 'New Paid', 0.99)] } }],
    ['/us/rss/topfreeapplications/', { feed: { entry: [] } }],
    [
      '/lookup?id=222&country=us',
      { resultCount: 1, results: [{ kind: 'software', trackId: 222, trackName: 'Still Paid', price: 4.99, formattedPrice: '$4.99', currency: 'USD' }] },
    ],
  ]);
  const state = { paidSeen: { us: { 222: { id: '222', price: 4.99 }, 444: { id: '444', price: 0.99 } } } };
  const { deals } = await detectDeals('us', state);
  assert.strictEqual(deals.length, 0, '无变化时不应识别出限免');
  console.log('✅ 无误报');
}

async function testFreeFeedFallback() {
  // lookup 失败但出现在免费榜 + 历史付费 => 兜底识别
  mockFetch([
    ['/us/rss/toppaidapplications/', { feed: { entry: [] } }],
    ['/us/rss/topfreeapplications/', { feed: { entry: [entry(555, 'Free By Feed', 0)] } }],
    ['/lookup?id=555&country=us', { resultCount: 0, results: [] }],
  ]);
  const state = { paidSeen: { us: { 555: { id: '555', name: 'Free By Feed', price: 3.99, priceLabel: '$3.99', currency: 'USD' } } } };
  const { deals } = await detectDeals('us', state);
  assert.strictEqual(deals.length, 1, 'lookup 失败时应由免费榜兜底识别');
  assert.strictEqual(deals[0].id, '555');
  console.log('✅ 免费榜兜底识别正确');
}

try {
  await testPaidToFree();
  await testNoFalsePositive();
  await testFreeFeedFallback();
  console.log('\n🎉 所有测试通过');
} catch (err) {
  console.error('❌ 测试失败:', err.message);
  process.exitCode = 1;
} finally {
  global.fetch = realFetch;
}
