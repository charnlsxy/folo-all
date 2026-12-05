# folo-server

一个**最小可用的 Folo 兼容后端**。目的是让 Folo 那套好看的阅读器 UI + AI 能力，脱离官方 `api.folo.is`，跑在你自己的服务器上，直接消费你已有的自建 RSSHub。

> 背景：Folo 官方服务端（follow-server）未开源，无法自托管。本项目从 Folo 客户端 SDK（`@follow-app/client-sdk@0.3.98`）反推出核心 API 契约，实现了让桌面端正常显示订阅、时间线、已读状态，并提供 AI 摘要/翻译/对话代理的最小接口集。

## 功能

- ✅ 单用户账号（本地固定账号 `local`，无需官网登录）
- ✅ 订阅管理：添加/取消/修改订阅，支持 `rsshub://` 路由（自动展开到你的 RSSHub）
- ✅ Feed 抓取与解析：RSS 2.0 / Atom，自动去重入库，定时刷新
- ✅ 时间线：条目列表、单条详情、已读/未读/收藏
- ✅ AI 代理：摘要、翻译、对话（流式），接任意 OpenAI 兼容端点（OpenAI / DeepSeek / 通义 / Ollama / vLLM…）
- ✅ OPML 导入导出
- ✅ SQLite 持久化（用 Node 22 内置 `node:sqlite`，**零原生编译、零外部数据库**）
- ⚠️ 不做：多用户、社区发现、列表分享、inbox 邮箱、同步引擎（客户端会自动降级为全量拉取）

## 环境要求

- **Node.js 22.5+**（需要内置 `node:sqlite`；当前验证环境 v22.22.2）
- 无需 PostgreSQL / Redis / 原生编译工具

## 快速开始

```bash
cd F:/project/folo-me/folo-server
npm install --legacy-peer-deps
cp .env.example .env
# 编辑 .env：填 RSSHUB_BASE_URL、AI_BASE_URL/AI_API_KEY/AI_MODEL
npm run dev        # 开发（热重载）
# 或
npm start          # 直接运行
```

默认监听 `0.0.0.0:3000`，数据在 `./data/folo-server.db`。

验证：

```bash
curl http://localhost:3000/healthz
curl http://localhost:3000/better-auth/get-session
```

## 配置（.env）

| 变量 | 说明 | 默认 |
|---|---|---|
| `PORT` / `HOST` | 监听地址 | `3000` / `0.0.0.0` |
| `USER_HANDLE` / `USER_NAME` / `USER_EMAIL` / `USER_PASSWORD` | 本地账号信息 | `local` / ... |
| `RSSHUB_BASE_URL` | 你的自建 RSSHub 地址 | `http://119.29.135.152:1200` |
| `RSSHUB_ACCESS_KEY` | RSSHub 访问密钥（若设置了 ACCESS_KEY） | 空 |
| `FEED_REFRESH_MINUTES` | 自动刷新间隔（0=关闭） | `15` |
| `AI_BASE_URL` | OpenAI 兼容 API 根地址（含 `/v1`） | `https://api.openai.com/v1` |
| `AI_API_KEY` | 模型 API Key | 空（AI 禁用） |
| `AI_MODEL` | 模型名 | `gpt-4o-mini` |
| `DATA_DIR` | 数据目录 | `./data` |

### RSSHub 接入说明

添加订阅时可以用两种方式：
- 完整 URL：`https://example.com/feed.xml`
- RSSHub 路由：`rsshub://github/trending` → 后端展开为 `${RSSHUB_BASE_URL}/github/trending`

若你的 RSSHub 设了 `ACCESS_KEY`，填到 `RSSHUB_ACCESS_KEY`，展开时会自动加 `?key=`。

> 注意：如果 RSSHub 在公网且配了反代/访问控制，请确保本后端服务器能访问到它（本项目实测时直连返回过 403，是 RSSHub 侧的访问策略问题，与本项目无关）。

### AI 接入示例

**DeepSeek：**
```
AI_BASE_URL=https://api.deepseek.com/v1
AI_API_KEY=sk-xxx
AI_MODEL=deepseek-chat
```

**本地 Ollama：**
```
AI_BASE_URL=http://localhost:11434/v1
AI_API_KEY=ollama
AI_MODEL=qwen2.5:7b
```

**通义千问（兼容模式）：**
```
AI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
AI_API_KEY=sk-xxx
AI_MODEL=qwen-plus
```

## 让 Folo 桌面端连接本后端

这是关键一步。因为 Folo 是 Electron 应用，API 地址在**构建时**写死，需要改源码重新构建：

1. 打开 Folo-dev 仓库（`F:/project/folo-me/Folo-dev`）
2. 修改 `apps/desktop/.env`（或 `.env.example` 对应的构建配置）里的：
   ```
   VITE_API_URL=http://<你的服务器IP>:3000
   ```
   同时按需改 `VITE_WEB_URL`（登录页跳转，本地可指向本后端或留空）。
3. 按 Folo 的构建流程重新打包桌面端：
   ```bash
   pnpm install
   pnpm --filter @follow/desktop build   # 具体脚本以该版本为准
   ```
4. 运行新客户端，启动后应直接进入本地账号（无需官网登录）。

客户端握手端点（本后端已实现）：
- `GET /better-auth/get-session` → 返回 `{code:0, session, user, ...}`
- 登录时任意邮箱/密码都会落到本地固定账号。

> 提示：Folo 客户端对 `/sync/state`、`/sync/delta` 返回 404 时会自动降级为「全量拉取」，本后端正是利用这一点，所以无需实现同步引擎。

## 已实现的接口

| 端点 | 用途 |
|---|---|
| `GET /better-auth/get-session` | 会话/用户信息（Plain 信封） |
| `POST /better-auth/sign-in/email`、`/sign-up/email` | 登录（本地账号） |
| `GET /status/configs` | 服务端能力开关 |
| `GET /feeds`、`GET /feeds/refresh` | feed 详情 / 刷新 |
| `GET /subscriptions` | 订阅列表（含 feed 内嵌） |
| `POST /subscriptions`、`PATCH`、`DELETE` | 订阅增删 |
| `POST /subscriptions/import`、`/parse-opml`、`GET /export` | OPML |
| `POST /entries` | 时间线列表（主） |
| `GET /entries`、`/readability`、`/check-new` | 条目详情 |
| `GET /reads`、`POST /reads`、`DELETE /reads`、`POST /reads/all` | 已读状态 |
| `GET /ai/summary`、`/translation`、`POST /ai/chat`、`/summary-title`、`GET /ai/chat/config` | AI |

响应信封遵循 Folo SDK 约定：多数端点 `{code:0, data:T}`；auth 等少数端点 `{code:0, ...T}`（平铺）。

## 验证记录

本地实测（2026-11-17）：
- 服务启动、健康检查、get-session：✅
- 通过 `rsshub://test/1` 添加订阅（RSSHub 抓取 → 解析 → 入库 5 条）：✅
- 订阅列表、时间线（feed 嵌套 + entry 内容）：✅
- 标记已读后未读数 5→4：✅
- OPML 导出：✅
- AI 端点无 key 时优雅报错、配置后可用：✅

## 局限与后续

- 单用户；无多设备同步（每次全量拉取）
- AI 摘要/翻译结果缓存在本地 DB，模型调用的 prompt 可在 `src/routes/ai.ts` 调整
- 若 Folo 客户端某个可选模块调用未实现端点，catch-all 会返回 `{code:0}` 空成功，一般不会崩溃；个别模块可能仍需在 `src/index.ts` 补端点
- 生产部署建议置于 HTTPS 反向代理之后（客户端 cookie / Bearer token 走加密通道）

## 项目结构

```
src/
  index.ts          # 入口：挂载路由、定时刷新、catch-all
  config.ts         # 环境变量
  db.ts             # SQLite schema（node:sqlite）+ 本地账号
  rss.ts            # RSS/Atom 解析（htmlparser2）
  feed-service.ts   # feed 抓取/入库/刷新调度
  serialize.ts      # DB 行 → Folo 客户端数据结构
  ai.ts             # OpenAI 兼容调用（同步 + 流式）
  util.ts           # 响应信封、URL 展开
  routes/
    auth.ts status.ts feeds.ts subscriptions.ts
    entries.ts reads.ts ai.ts opml.ts
```
