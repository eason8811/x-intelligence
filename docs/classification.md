# TypeSafe Jev 分类

采集与分类仍可独立运行。用户可以在 `/settings/accounts` 为已连接 X 账号启动分类批次，也可以显式点击“采集并分类”顺序执行两个阶段；绑定时的首屏采集不会调用 Jev，也没有自动调度。长运行 Collector 逐条调用 TypeSafe Jev，并将主题、标签、相关性和实际模型版本写回数据库。

领取和计数都限定在指定 `x_account` 曾观察到的帖子中。`x_post` 与分类结果仍按 X Post ID 全局去重；同一帖子被多个账号观察时，分类结果可以复用，但未观察到该帖的账号不会通过自己的分类按钮触发它。一个账号同一时间只允许一个分类批次。

## 运行

在根目录 `.env` 配置：

```env
DATABASE_URL=...
JEV_API_KEY=...
JEV_MODEL=jev-1.14.0
```

执行小批次：

```bash
pnpm x:classify --account-id <connected-x-account-id> --count 5
```

命令行同样要求指定已连接的 X 账号 ID。页面操作每批最多处理 20 条；待处理帖子按该账号最近观察时间倒序处理。失败记录变为 `FAILED`，保存安全错误码。Web 页面只展示任务进度和错误码，不展示原始异常或帖子请求内容。重试只领取 `FAILED`，不会混入 `PENDING`：

```bash
pnpm x:classify --account-id <connected-x-account-id> --count 5 --retry-failed
```

超过一小时仍为 `PROCESSING` 的记录会在同一账号下一次启动分类任务时转为 `FAILED`。分类任务状态和进度暂存在长运行 Collector 的内存中；页面刷新会重新连接该 Collector 实例中的活动任务。帖子分类状态与尝试审计则持久化在 PostgreSQL。当前不自动重试，也未接入 Cron。

## 用户触发的采集并分类

账号卡片上的“采集并分类”会先执行一次 For You 采集，再按刚创建的 `feed_run.id` 领取其中仍为 `PENDING` 的帖子。领取限制在该 X 账号和本次运行，批次上限为 20；如果本次采集超过 20 条，会继续领取后续批次，直到本次运行没有可领取的待分类帖子。既有 `FAILED` 记录不会在这个流程中自动重试，应使用“重试失败”。

Collector 会返回 `COLLECTING`、`CLASSIFYING`、`COMPLETED` 阶段和累积进度。若采集失败，任务标记为 `FAILED`；若采集成功但分类有帖子失败或分类阶段发生错误，标记为 `PARTIAL`，采集数据和已成功的分类仍保留在数据库，用户可用独立分类控件继续处理。组合操作开始前需要配置 Jev API Key；缺少配置时不会启动采集。分类和采集任务在同一账号上互斥，避免并发任务交叉领取。

任务状态保存在长运行 Collector 的内存中，页面通过 Web API 轮询。Collector 重启会丢失尚未结束任务的进度状态，但已写入数据库的运行、观察、分类和审计数据仍会保留；该流程不使用 Cron 或后台自动调度。组合操作会调用 Jev 并产生相应 API 用量。

如果 TypeSafe API 必须经 HTTP 代理访问，启动 Collector 的进程时需提供 `HTTP_PROXY`/`HTTPS_PROXY`（或小写变量）以及 `NODE_USE_ENV_PROXY=1`。`turbo.json` 已将这些变量透传给开发模式下的 `remote-browser:dev` 任务。生产环境需要在 Collector 进程启动环境中配置同样的变量。

## 每次调用的审计记录

每次尝试会在请求 Jev 前新增一行 `post_classification_attempt`：

- `request_snapshot` 保存实际使用的 endpoint、方法、超时、非敏感请求头和完整 JSON 请求体。它包含帖子文本、引用帖文本、语言和问题定义，不含 `Authorization` 或 API Key。
- 成功收到 JSON 响应后，`response_snapshot` 保存 Jev 原始响应对象，包括 `answers`、模型和 token usage。即使响应结构无法映射到业务 DTO，也会保留该响应并将尝试标为 `FAILED`。
- 网络、HTTP 或 JSON 解析失败时，保存请求快照与安全错误码；没有可用的 Jev JSON 响应时，`response_snapshot` 为空。
- 每次重试新增一条尝试记录；`post_classification` 仍保存当前业务结果。审计行通过帖子 ID 与原帖关联，并按请求开始时间排序。

请求快照会重复保存 `x_post` 中的文本。当前没有自动过期或清理任务；按项目的数据保留要求处理这些快照。审计记录依赖 `0002_happy_nighthawk.sql` migration；其他数据库环境需先审阅并应用：

```bash
pnpm db:migrate
```

查看最近调用及其结果：

```sql
SELECT post_id, attempt_number, provider, classifier,
       model_requested, model_returned, status, error_code,
       started_at, completed_at
FROM post_classification_attempt
ORDER BY started_at DESC
LIMIT 10;

SELECT post_id, request_snapshot, response_snapshot
FROM post_classification_attempt
ORDER BY started_at DESC
LIMIT 1;
```

第一次实际运行的 5 条分类发生在审计表实现之前，因此没有对应的请求或响应快照，无法从当前分类结果还原原始 Jev 回答。

## 分类字段

- `topic` 使用共享 DTO 中的 11 个主主题之一。
- 标签从当前有限候选集筛选；只有 Jev 判定概率不低于 `0.5` 的标签会保存。
- `relevance_score` 将 Jev 的 0–4 评分除以 4，保存为 0–1。
- `classifier` 固定为 `jev`，`classifier_version` 使用 API 响应里的版本化模型 ID。

当前候选标签：OpenAI、Claude、Gemini、LLM、Agent、MCP、RAG、Java、Spring、React、Next.js、Vue、Database、DevOps、GitHub、Open Source。之后可根据真实结果调整。

## 发送到 TypeSafe 的数据

请求只包含帖子文本、引用帖文本和语言；不包含帖子 ID、作者 ID、用户名、作者名称、帖子 URL 或图片。API Key 仅由服务端进程读取，不写入日志或数据库。

TypeSafe 文档说明 Jev 不使用客户输入和输出训练模型，数据在美国处理；标准使用没有公开的固定保留时长。若需要响应后立即删除请求内容，可在 TypeSafe 控制台启用 Zero Data Retention。首次实际运行前请确认账号侧的数据保留设置符合项目要求。参见 [模型文档](https://docs.typesafe.ai/models) 与 [数据处理说明](https://help.typesafe.ai/articles/5974925716)。

用户于 2026-12-17 回报：在 Windows 环境设置代理及 `NODE_USE_ENV_PROXY=1` 后，单条重试和 5 条批次均成功；此前同环境的批次因网络策略返回 HTTP 451。用户的审计查询已读到成功的 Jev 原始响应和成功尝试记录。

当前 `/settings/accounts` 可按连接账号启动 `PENDING` 批次或显式重试 `FAILED` 批次，显示已处理、成功、失败和剩余数量。分类领取按账号观察记录过滤；没有跨账号扫描全库的 UI 操作。页面与命令行的单批次上限均为 20，仍需用户主动启动下一批。
