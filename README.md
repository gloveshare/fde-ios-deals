# 🎁 iOS 限免监控与推送

监控 **中国区 / 港区 / 美区** App Store 的限免 App，发现「原本付费、现在免费」的应用后，通过
**Bark / PushDeer / 飞书 / 自定义 Webhook** 推送到手机，并提供一个静态网页查看所有历史限免。

- ⚙️ 纯静态前端 + GitHub Actions 定时任务，**零服务器、零成本**
- 🌏 多地区：中国区（cn）、港区（hk）、美区（us），可任选
- 🔔 多通道推送：Bark、PushDeer、飞书，以及通用 Webhook（可对接企业微信/n8n等）
- 📱 响应式网页，支持亮/暗色，支持按地区筛选与搜索
- 🧠 智能识别：基于付费榜历史价格对比，只在真正「付费 → 免费」时通知，避免漏报/误报

---

## 工作原理

```
GitHub Actions（每 30 分钟）
        │
        ▼
scripts/index.js
   ├─ 抓取 iTunes RSS「付费榜」「免费榜」
   ├─ lookup 校验价格
   ├─ 与 data/state.json 中的历史价格对比
   │     若某 App 历史为付费、现在价格为 0 → 判定为限免
   ├─ 去重（每个地区每个 App 只推一次）
   ├─ 调用 notify.js 推送到已配置渠道
   └─ 更新 data/deals.json（前端展示）+ data/state.json（基线）
        │
        ▼
GitHub Pages 部署 index.html，读取 data/deals.json 展示
```

> 说明：App Store 没有公开的「限免 API」。本项目用 iTunes 公开榜单 + 价格查询，
> 通过**记录每个付费 App 的历史价格**来判断它是否变成免费，这也是各类限免工具通用的做法。

---

## 快速开始

### 1. Fork / 创建仓库并上传本项目

把本目录内容推到你的 GitHub 仓库。工作流支持 `main` 和 `master`，并部署仓库的默认分支。

### 2. 配置通知渠道

在仓库 **Settings → Secrets and variables → Actions** 中添加：

| 名称 | 类型 | 说明 | 示例 |
| --- | --- | --- | --- |
| `BARK_URL` | Secret | Bark 推送地址（含 key） | `https://api.day.app/YOUR_KEY` |
| `PUSHDEER_URL` | Secret | PushDeer 服务地址 | `https://api2.pushdeer.com/message/push` |
| `PUSHDEER_KEY` | Secret | PushDeer 推送 key | `PDUxxxx` |
| `FEISHU_WEBHOOK` | Secret | 飞书机器人 Webhook | `https://open.feishu.cn/open-apis/bot/v2/hook/xxxx` |
| `WEBHOOK_URL` | Secret | 通用 Webhook | 任意接收 JSON 的地址 |
| `APP_REGIONS` | Variable | 监控地区 | `cn,hk,us` |
| `SITE_URL` | Variable | 前端地址（推送里的按钮） | `https://ice-a.github.io/ios-deals` |
| `NOTIFY_ON_FIRST_RUN` | Variable | 首次是否立即推送 | `false` |

> 只需配置你实际使用的渠道，未配置的渠道会自动跳过。
> 至少配置一个，否则只会更新网页数据、不发送通知。

### 3. 开启 GitHub Pages

仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。

### 4. 触发首次运行

进入 **Actions → iOS 限免监控 → Run workflow**。
选择仓库的默认分支（`main` 或 `master`）运行，等待 `scan` 和 `deploy` 两个任务成功后，再访问 Pages 地址。
首次运行会**建立价格基线**（不会推送），之后每 30 分钟自动检测新限免并推送。

---

## 本地测试

需要 Node.js 18+（自带 `fetch`）。

```bash
# 扫描并生成数据
node scripts/index.js

# 测试通知渠道是否配置正确（会真的发一条示例消息）
BARK_URL="https://api.day.app/你的KEY" node scripts/test-notify.js

# 运行限免识别逻辑的单元测试（离线、不联网）
node scripts/appstore.test.js
```

本地运行会把数据写入 `data/` 目录，可用任意静态服务器预览：

```bash
npx serve .        # 或 python3 -m http.server
# 打开 http://localhost:3000 查看 index.html
```

---

## 环境变量一览

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_REGIONS` | `cn,hk,us` | 监控地区，可选 `cn` `hk` `us` |
| `FEED_LIMIT` | `100` | 每区抓取榜单长度（最大 200） |
| `MAX_DEALS` | `500` | 前端保留记录数 |
| `NOTIFY_ON_FIRST_RUN` | `false` | 首次运行是否推送 |
| `SITE_URL` | 空 | 前端地址，用于推送按钮 |
| `BARK_URL` | 空 | Bark 完整推送地址 |
| `BARK_GROUP` | `iOS 限免` | Bark 消息分组 |
| `BARK_SOUND` | `bell` | Bark 提示音 |
| `PUSHDEER_URL` | 空 | PushDeer 服务地址 |
| `PUSHDEER_KEY` | 空 | PushDeer key |
| `FEISHU_WEBHOOK` | 空 | 飞书机器人 Webhook |
| `WEBHOOK_URL` | 空 | 通用 JSON Webhook |

> 更多细节见 `.env.example`。

---

## 各渠道配置说明

### Bark
1. App Store 搜索安装 **Bark**。
2. 复制 App 首页显示的推送地址（形如 `https://api.day.app/你的KEY`）。
3. 填入 `BARK_URL` 即可。自建服务器同样使用完整 URL。

### PushDeer
1. 安装 PushDeer 并登录，获取 **Push Key**。
2. `PUSHDEER_URL=https://api2.pushdeer.com/message/push`，`PUSHDEER_KEY=你的key`。

### 飞书 / Lark
1. 在飞书群中添加**自定义机器人**。
2. 复制 Webhook 地址填入 `FEISHU_WEBHOOK`。本项目使用「消息卡片」格式，消息较美观。

### 通用 Webhook
配置 `WEBHOOK_URL` 后会 POST 如下 JSON，可用于对接企业微信中转、n8n、自建服务：

```json
{
  "text": "🎁 iOS 限免 · 2 款",
  "deals": [
    {
      "region": "us",
      "name": "Sample App",
      "artist": "Demo Developer",
      "originalPrice": 2.99,
      "originalPriceLabel": "$2.99",
      "url": "https://apps.apple.com/us/app/id000000000",
      "icon": ""
    }
  ]
}
```

---

## 常见问题

**为什么第一次运行没收到推送？**
首次运行需要抓取当前付费榜建立「价格基线」，此时还不知道哪些 App 曾经付费，
因此默认只记录不推送（`NOTIFY_ON_FIRST_RUN=true` 可改为立即推送）。之后有新限免就会推送。

**多久会发现新限免？**
Actions 每 30 分钟运行一次，即最迟约 30 分钟发现。GitHub 定时任务可能因负载延迟几分钟。

**某个 App 之前付费、现在免费，为什么没识别到？**
只有当该 App 在监控开始后**曾出现在付费榜中**才会建立记录。若它在监控前就已经是免费的，
无法判断其原始价格，故不推送。可适当调大 `FEED_LIMIT` 扩大覆盖范围。

**会不会重复推送？**
不会。`data/state.json` 记录了已推送的 `地区:AppID`，同一 App 在同一地区只推送一次。

**Actions 定时任务不触发？**
GitHub 对长期无提交的仓库会暂停定时任务，建议偶尔手动触发一次，或仓库保持一定活跃度。

---

## 目录结构

```
.
├── index.html                  # 前端展示页面（GitHub Pages）
├── data/
│   ├── deals.json              # 限免记录（前端读取）
│   ├── meta.json               # 地区/更新时间等元信息
│   └── state.json              # 价格基线与已推送标记（勿手动改）
├── scripts/
│   ├── index.js                # 主流程
│   ├── appstore.js             # 抓取与限免识别
│   ├── notify.js               # 多通道推送
│   ├── regions.js              # 地区定义
│   ├── test-notify.js          # 渠道连通性测试
│   └── appstore.test.js        # 识别逻辑单元测试
├── .github/workflows/scan.yml  # 定时扫描 + 部署
├── .env.example                # 环境变量示例
└── package.json
```

---

## License

MIT
