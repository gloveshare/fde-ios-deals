// 通知渠道连通性测试：node scripts/test-notify.js
// 发送一条示例限免消息到所有已配置的渠道。
import { notifyAll, availableChannels } from './notify.js';

const sample = [
  {
    id: '000000000',
    region: 'us',
    name: 'Sample App',
    artist: 'Demo Developer',
    originalPrice: 2.99,
    originalPriceLabel: '$2.99',
    icon: '',
    url: 'https://apps.apple.com/us/app/id000000000',
  },
  {
    id: '111111111',
    region: 'cn',
    name: '示例应用',
    artist: '演示开发者',
    originalPrice: 6,
    originalPriceLabel: '¥6.00',
    icon: '',
    url: 'https://apps.apple.com/cn/app/id111111111',
  },
];

const channels = availableChannels();
if (!channels.length) {
  console.log('未检测到任何通知渠道。请先设置环境变量，例如：');
  console.log('  export BARK_URL="https://api.day.app/你的KEY"');
  console.log('  export FEISHU_WEBHOOK="https://open.feishu.cn/open-apis/bot/v2/hook/xxx"');
  process.exit(0);
}

console.log('将向以下渠道发送测试消息：', channels.join(', '));
const results = await notifyAll(sample);
for (const r of results) {
  if (r.skipped) {
    console.log(`- ${r.channel}: 跳过（未配置）`);
    continue;
  }
  const detail = r.results
    ?.map((x) => (x.ok ? 'OK' : `失败 status=${x.status} ${x.error || x.body || ''}`))
    .join(' | ');
  console.log(`- ${r.channel}: ${r.ok ? '✅ 成功' : '❌ 失败'}  ${detail || ''}`);
}
process.exitCode = results.some((r) => !r.skipped && !r.ok) ? 1 : 0;
