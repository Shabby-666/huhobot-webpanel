# HuHoBot WebPanel（Cloudflare Workers 版）

把 PenguinClient / HuHoBot 的 `config.yml` 搬到网页上编辑：上传配置 → 得到专属链接 → 在线修改 → 保存 → 在游戏内执行一条命令应用更改。

这是原生 WebUI（`common/Bot/src/main/resources/webui/`）的 Cloudflare Workers 复刻版，表单 schema 与 `WebUiSchema.kt` 一一对应（`npm test` 会自动校验两边字段路径一致）。

## 工作逻辑

1. 打开 Worker 根路径（或插件执行 `/hb webpanel` 后给出的链接），上传 `config.yml`。
2. Worker 解析 YAML，生成 10 位随机 ID（形如 `bhjf2310th`），把配置存进 KV，返回面板链接。
3. 用户打开 `https://webpanel.huhobot.dpdns.org/bhjf2310th`，页面从 `/api/panel/<ID>` 读取 schema 与当前值并渲染表单。
4. 用户修改任意分节，点击「保存更改」；Worker 把改动写回 YAML 并给出命令 `hb config bhjf2310th`。
5. 用户在游戏内（或控制台）执行该命令；插件从 `/api/config/<ID>` 拉回最终 `config.yml`，原子替换本地文件并完整重载。

> 链接里的 ID 就是配置文件的访问凭证（没有额外登录密码），不要公开分享。
> 每个链接有 5 分钟闲置有效期：打开页面、保存、插件 `hb config` 拉取都会顺延 5 分钟；连续 5 分钟无人访问后会话立即销毁，链接返回「已过期」，需重新上传配置。

## 目录结构

```
src/
  index.js              Worker 路由与 KV 读写
  schema.js             WebUiSchema.kt 的 JS 复刻
  yaml-utils.js         YAML 解析 / 摊平 / 写回（保留注释）
  ui/index.html         页面骨架（上传页 + 配置面板）
  ui/style.client.txt   从原 WebUI 复制的样式（末尾追加了上传/命令条样式；以文本方式打包，运行时从 /style.css 提供）
  ui/app.client.txt     前端 JS（以文本方式打包进 Worker，运行时从 /app.js 提供）
tests/                  本地单测（含 schema 与 Kotlin 的一致性校验）
wrangler.toml           Worker 配置
```

## 部署

```powershell
cd L:\HuHoBotWebPanel
npm install
npx wrangler login
npx wrangler deploy
```

- 存储用的是 **Workers KV**（当前账号未开通 R2，所以没用强一致的 R2）。KV 最终一致；如果保存后马上执行 `hb config` 读到了旧配置，稍等片刻再执行一次即可。
- `wrangler.toml` 里已写好独立的 KV 命名空间 ID；要换命名空间就改 `id`。
- 绑定自定义域名 `webpanel.huhobot.dpdns.org` 后，链接会自动使用该域名；也可以设置环境变量 `BASE_URL` 固定生成链接的根地址（需以 `/` 结尾）。
- 想改 Worker 名字就改 `name`；部署后把域名指向该 Worker 即可。

## Cloudflare Workers Builds（Git 自动部署）

仓库：`https://github.com/Shabby-666/huhobot-webpanel`（私有仓库，主分支 `main`）

在 Cloudflare 控制台 → 该 Worker → Settings → Build 里连接这个仓库，建议这样填：

- Root directory：`/`（留空）
- Build command：`npm run build`（仓库里的脚本会执行 `npm install`，保证 `yaml` 依赖可用）
- Deploy command：`npx wrangler deploy`
- 生产分支：`main`

Worker 名字必须和 `wrangler.toml` 里的 `name = "huhobot-webpanel"` 一致。
`wrangler.toml` 里写的是已有的 KV 命名空间 ID，Git 部署会直接复用现有会话数据，不会丢。

本地验证（不上传）：

```powershell
npm test                              # YAML 读写 / Worker 全流程 / schema 一致性
npx wrangler deploy --dry-run         # 检查打包是否成功
```

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/` | 上传页面 |
| GET | `/<ID>` | 配置面板页面 |
| POST | `/api/upload` | `{ content, filename }` → `{ token, url, command }` |
| GET | `/api/panel/<ID>` | `{ token, schema, values, ... }` |
| POST | `/api/panel/<ID>` | `{ changes: { "dotted.path": value } }` → `{ ok, command, applied, values }` |
| GET | `/api/config/<ID>` | 原始 `config.yml`（插件 `hb config` 使用） |
| GET | `/api/download/<ID>` | 同上，但带下载响应头 |
| GET | `/api/health` | 健康检查 |

限制：单份配置 ≤ 2 MB，请求体 ≤ 512 KB，插件读取响应 ≤ 4 MB。

## 插件端

已适配 Spigot/Paper/Purpur/Folia 主插件：

- `/hb webpanel`：异步上传当前 `config.yml` 并回给管理员面板链接。
- `/hb config <ID>`：异步拉取保存后的完整配置，校验后原子替换 `config.yml` 并完整重载（无需重启服务器进程）。
- 新增配置项 `webpanel.base-url`，默认 `https://webpanel.huhobot.dpdns.org/`，可在原 WebUI 的「WebPanel」分节或 `config.yml` 里修改。留空同样回退到默认值。
- Base URL 必须指向 Worker 的根路径（例如 `https://webpanel.huhobot.dpdns.org/`），不要带 `/api` 或子路径。

Velocity / BungeeCord 代理端也已接入同样的 `webpanel` 与 `config` 子命令（共用 `agent.web.WebPanelClient`）。Nukkit / Allay 目录只是未参与构建的遗留代码，未接入。

## 与本地 WebUI 的关系

- 本地 WebUI 直接读写服务器上的 `config.yml`，需要能访问服务器本机端口。
- 本 WebPanel 是“离线编辑 + 命令回灌”：Worker 只保存一份 YAML 副本，真正生效仍由插件执行命令完成，因此不需要端口映射，也不需要把管理密码放到公网。
- 两边的 schema 由 `tests/schema-parity.test.js` 守住；改了 `WebUiSchema.kt` 后请同步 `src/schema.js`，再跑一次 `npm test`。
