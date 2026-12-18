# X Intelligence

将授权 X For You 推荐流转换为结构化、可分类、可检索的信息收件箱。

项目基线见 [交接文档](docs/handoff.md)，开发约束见 [AGENTS.md](AGENTS.md)。当前已实现工具账号认证、服务端远程 X 账号绑定、按账号采集、信息流展示，以及 Jev 分类命令和账号页分类操作。用户已回报真实采集和 Jev 分类成功；生产部署、自动调度和多账号隔离验收仍需单独完成。

## 环境与运行

使用 Node.js 22.14+ 和 pnpm 12.9.1（版本固定于 packageManager），推荐 Node.js 24 LTS。

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm lint
pnpm build
pnpm typecheck
```

Web：`http://localhost:3000`，提供 `/dashboard`、`/feed`、`/runs` 和 `/settings/accounts`。
Collector：`http://localhost:3001/api/health`，返回 `{"status":"ok"}`，不包含 Web UI。

共享 package 通过 workspace 导出 TypeScript 源码，build 执行类型检查，Next.js 负责应用打包。无需额外打包库。

## 目录

```text
apps/
  web/                 # Next.js App Router、Tailwind v4、shadcn/ui
  collector/           # Next.js API-only
packages/
  db/src/              # Schema、Neon 连接工厂
  db/drizzle/          # 版本化 SQL migration 与元数据
  x/src/               # X DTO、selector 与 parser 工具
  classifier/src/      # PostClassifier 接口与 TypeSafe Jev 适配器
  shared/src/          # DTO、主题及任务状态
docs/                 # 交接及阶段验证记录
```

## 数据库 migration

将 `.env.example` 复制为根目录 `.env` 并设置 DATABASE_URL。模板中的其他凭证暂不需要配置。

```bash
pnpm db:generate
pnpm db:check
pnpm db:migrate
```

`db:generate` 生成可审查的 SQL，不访问数据库；`db:check` 检查 migration 元数据；`db:migrate` 实际修改 DATABASE_URL 指定的数据库。构建不会自动执行 migration。

模型包括 x_post、feed_run、feed_observation、post_classification 和加密会话表 x_auth_session。X Post ID 使用字符串；观察记录使用 `(run_id, post_id)` 联合主键，position 从 1 开始表示本次采集中首次观察的顺序；时间使用 timestamptz，应用侧按 UTC 处理。updated_at 必须由后续写入逻辑主动更新。

分类结果字段在 PENDING 状态允许为空，CLASSIFIED 状态要求主题、分数、分类器、实际版本和分类时间完整。标签使用 text[]，不限制为数据库 enum。

## 凭证与后续工作

真实密钥和浏览器登录态不提交 Git；使用服务端环境变量，不加 NEXT_PUBLIC_ 前缀。当前 X storageState 在写入 PostgreSQL 前用 `X_AUTH_ENCRYPTION_KEY` 进行 AES-256-GCM 加密。

For You 探针 `x:collect:probe` 仍只写本机调试文件；Web 账号页可通过长运行 Collector 将授权账号的帖子写入 PostgreSQL。推荐顺序与 X 页面逐条对应仍未验收。账号页提供独立采集、独立分类/失败重试，以及用户显式点击的“采集并分类”；组合操作只分类本次采集运行中的待分类帖子。绑定时的首屏采集仍不会调用 Jev，也不接入 Cron。远程绑定浏览器由长运行 Collector 提供，不要求最终用户安装本地助手。

## 绑定 X 账号

在工具账号登录后打开 `/settings/accounts`，选择“启动远程浏览器”，在页面提供的可见浏览器中手动登录 X 并确认账号。服务端只将加密后的浏览器会话存入数据库；密码和验证码不会由工具表单读取。Collector 需保持长运行，详细部署配置见 [交接文档](docs/handoff.md) 的 Phase 5-B。

完成绑定后可从账号卡片启动 For You 采集。要单独探测解析器与 X 接口时：

```bash
pnpm x:collect:probe --count 5 --pages 1
```

探测结果含账号可见帖子内容，只写入本机 `debug-artifacts/x-probe/`，不提交、不公开；详见 [For You 探测](docs/for-you-probe.md)。这项本地探测不代表采集排序、分页或长期稳定性已验收。

## TypeSafe Jev 分类

```bash
pnpm x:classify --account-id <connected-x-account-id> --count 5
```

也可以在 `/settings/accounts` 中对已连接账号启动待分类批次、显式重试失败批次，或点击“采集并分类”顺序执行一次采集和分类；页面显示当前阶段和分类进度。组合操作只领取本次 `feed_run` 新观察到且仍为 `PENDING` 的帖子，分类失败会显示部分完成，已落库的采集结果会保留。Collector 读取 `JEV_API_KEY`、`JEV_MODEL` 和 `DATABASE_URL`，默认模型为 `jev-1.14.0`。请求只发送帖子文本、引用帖文本和语言，不发送帖子 ID、作者、账号名或 URL。命令行按账号领取，`--retry-failed` 只重试该账号观察到的 `FAILED` 记录。若 TypeSafe 请求需经代理，Collector 启动环境需配置 `HTTP_PROXY`/`HTTPS_PROXY` 和 `NODE_USE_ENV_PROXY=1`。数据处理和审计细节见 [分类流程说明](docs/classification.md)。
