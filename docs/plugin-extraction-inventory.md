# BodySense 插件抽取盘点

## 范围与口径

基准：分支 `feat/bodysense-plugin-shell`，提交 `aadb4b23708bb1323c437239b7dda84361f8847c`。
对应活动任务为 GitHub Issue #669、插件壳 PR #670。本文件是可重复核对的抽取边界资料，不是实施计划或完成回执。
“砍掉不带走”仅表示不进入离线插件，不表示本次删除独立应用代码。
分类为「可直接抽取复用 / 需适配后抽取 / 砍掉不带走」；pose 按任务要求单独保留开放项，不强行归类。
体量为源码文件的物理行数量级，包含所在目录测试，不代表业务复杂度；生成代码另列。
证据来自下列实际源码、配置和契约，未以目录名称推断功能，也未运行生产或访问用户数据库。

## Go 后端模块

以下路径均相对 `apps/api/internal/`。服务和仓储目录较大，按真实责任边界归并；不意味着整目录可直接搬迁。

| 路径                               | 职责及已读证据                                                                                                    | 体量（文件/行，约）  | 外部依赖与抽取分类                                                                           |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------- |
| `domain/`                          | `safety` TrainerGate 对固定状态快照作 fail-closed 判断；`trainingplan` proposal 预提交与期限规则                  | 6 / 1,203            | uuid、时间，无数据库；可直接抽取复用，调用方仍负责身份与持久化                               |
| `localbody/`                       | `service.go` 打开 profile SQLite、读取有来源的投影；`schema.sql` 建表                                             | 2 Go / 313，另有 SQL | modernc SQLite、trainingplan；可直接抽取复用，已在壳调用链中                                 |
| `model/`                           | BodyFact/Observation/Hypothesis、SafetyRestriction、ThreadProjection 等实体、校验与状态；模型含 GORM 标签和 jsonb | 73 / 6,946           | uuid、GORM datatypes；需适配后抽取，保留校验和安全语义，解除 PG 存储表示                     |
| `service/`                         | `body_fact_service.go` 校验 owner、事实和区域后调用 ledger；body state、训练、安全、agent 服务编排                | 255 / 46,750         | repository、AI runtime、存储等依具体服务；需适配后抽取，不可将用户确认交给模型               |
| `repository/`                      | BodyFact 账本、修订读取、来源核验、statement erasure、运行与消息持久化                                            | 146 / 24,237         | GORM/Postgres、事务；需适配后抽取业务不变量，现有 SQL 实现不直接进入 SQLite                  |
| `consultation/`                    | durable message parts、Body Explorer metadata 校验、咨询编排                                                      | 23 / 5,894           | service、GORM JSON、运行协议；需适配后抽取，不能直接沿用远程会话链                           |
| `dto/`、`stream/`、`runtimeproto/` | HTTP 错误封装、带 Run/Turn/Message ID 的流事件、可恢复 stream writer、运行协议                                    | 3/295、3/326、2/189  | HTTP、protobuf 等；需适配后抽取适用契约，壳当前是 MCP stdio 而非 SSE                         |
| `transport/`、`handler/`           | HTTP API、身份提取、BodyState/ledger 路由与错误映射                                                               | 94/15,284、1/33      | Gin、认证、repository；砍掉不带走远程 HTTP 入口；领域校验归领域层保留                        |
| `auth/`、`middleware/`、`captcha/` | Supabase JWT/JWKS、身份 provision、知识操作权限、ALTCHA 注册 hook                                                 | 3/498、3/223、4/850  | Supabase、JWT、Redis、Standard Webhooks；砍掉不带走账户和注册链，由宿主提供可信 profile 边界 |
| `database/`、`config/`             | `database.go` 从 DB_* 创建 GORM Postgres 连接，独立应用配置                                                       | 6/379、4/434         | PG、环境配置；砍掉不带走服务器启动配置                                                       |
| `uploadstorage/`                   | 本地文件存储与对象存储抽象                                                                                        | 7/795                | 文件系统、OSS 相关实现；需适配后抽取本地路径及资产校验，云端实现不带走                       |
| `dr/`                              | 备份对象存储、filesystem 与 OSS store、恢复管理                                                                   | 8/1,163              | OSS、文件系统；砍掉不带走服务器 DR 调度，profile 备份/删除协调由宿主承担                     |
| `episodicrecall/`                  | 带来源的 episodic note 召回、中文 bigram tokenizer                                                                | 5/728                | owner-scoped note store，PG 相关语义；砍掉不带走 shadow episodic memory，壳 README 明确排除  |
| `observability/`                   | slog 服务日志初始化                                                                                               | 2/81                 | 标准日志；需适配后抽取，不能照搬服务端身份与日志数据面                                       |
| `generated/`                       | 生成协议代码                                                                                                      | 2/27,457             | 生成器与契约；需适配后按实际需要重新生成，不作为手写领域逻辑搬运                             |

## 身体数据、SQLite、dataset 与迁移

- 可直接抽取复用：`apps/api/internal/localbody/service.go` 的 `Open`、`Health`、读取投影；内核 main 只调用本地 service，没有启动旧 HTTP 服务。
- 实际 SQLite 文件为宿主传入绝对 `data-dir` 下的 `body.sqlite`，不是仓库内数据库。目录权限 0700、文件 0600，拒绝数据库符号链接；单连接、DELETE journal、foreign keys 和 busy timeout。
- `schema.sql` 由 Go embed 后在事务中执行：`local_schema` 版本 1，业务表包括 measurements、facts、observations、episodes、safety、assessments、diagnoses、training_plans、sessions、equipment、assets。
- assessments/training_plans 区分 draft 与 user_confirmed；assets 存相对路径、SHA256、大小和用途。声明表存在不等于已实现每张表完整录入流程。
- 需适配后抽取：旧 `model/` 与 `repository/` 的事实、修订、来源、撤回及 owner 约束；不能把 JSON payload 表视为已经迁完旧账本。
- 旧迁移在 `apps/api/migrations/`，含 baseline、Supabase identity、episodic notes/erasure 等 SQL；旧 `database/database.go` 使用 Postgres。现有 SQLite schema 不等于这些迁移的自动转换器，未发现该调用链中的 PG→SQLite 数据迁移。
- `bodysense.body` 是根 manifest 的 dataset ID，不是 SQLite 文件名；`context/schema.json` 才是发布摘要的 JSON Schema。
- manifest 声明 objectTypes 为 assessment、metric、injury、training_plan；schema 当前仅接受 assessment、training_plan，且 `status=user_confirmed`、revision 为宿主回填的非空字符串（首写传 null，宿主 mint 64 位十六进制内容哈希并回填，更新回传上次值，过期回 CONFLICT）、layer=daily/digest、summary≤8000，要求 sourceRef 和 observedAt。
- `retention: {}` 没有确定保留天数。`plugin/README.md` 明记宿主 context.write、dataset opt-out、卸载/删除、备份协调待接；不能将声明解读为已完成宿主索引或写入。

## Web 前端

- `apps/web/package.json`：React 19、TypeScript、Vite、React Router、TanStack Query、Zustand、Tailwind；三维展示用 Three、React Three Fiber/Drei、Vanatome，校验用 Zod。
- 可直接抽取复用：现有 embed 已复用 `BodyOverview` 和懒加载 `BodyExplorer3D`，证明展示组件可进入独立入口；不代表整个 consultation feature 无后端依赖。
- 需适配后抽取：旧工作台的数据选择器、状态、来源和修订展示；`src/lib/openapi-client.ts` 通过 authenticated fetch 调 API，`src/stores/authStore.ts` 从 Supabase session 注入 Bearer token。这些耦合面需转为宿主桥接及本地投影。
- 砍掉不带走：旧登录/注册、Supabase session 与远程 API 初始化链。embed 使用 MemoryRouter、独立 QueryClient 和 EmbedBridge，读取三个限定工具。
- `src/embed/bridge.ts` 校验 parent source、nonce、消息 schema，处理 initialize/hostContext/toolResult/dispose；注释明确等待冻结宿主 DTO，未发明写 capability 调用。不能宣称宿主通信契约已全部落定。
- `vite.embed.config.ts` 设置相对 base、禁用 publicDir、使用本地 anatomy catalog，并替换 atlas pin/diagnostics，防止 embed 诊断初始化旧认证或联系旧 API。

## AI 服务、提示词与工作流

- 实际服务仍在 `apps/ai-service`：Python ≥3.13、FastAPI/Uvicorn；依赖 OpenAI SDK、Pydantic AI、LangGraph、psycopg/pgvector、Redis。当前 Go 插件内核没有调用这套 Python 服务。
- 体量：`src/agents` 7 文件/898 行，`runtime` 22/3,763，`services` 46/6,880，`prompts` 9/968，`rag` 24/5,312，`configuration` 8/799（Python 源码物理行）。
- 需适配后抽取：`src/prompts/{assessment,consultation_intake,consultation,diagnosis,treatment,posture}.py` 的业务提示词及对应 agents/configuration；需通过宿主模型和工具边界接入，提示词不拥有持久化、用户确认或安全裁决权。
- `runtime/consultation_thread_intake.py` 使用 LangGraph interrupt；`checkpoint_retention.py` 处理 Postgres checkpointer、Run 清理与中断保护。工作流需适配宿主持久状态及人工中断协议，不能简单搬提示词替代。
- `rag/knowledge_library.py` 使用 psycopg pool 与 pgvector；ingest 使用 PG JSON，video_pipeline 还有 subprocess 与 ASR/splitter 链。知识内容/切分规则需适配后抽取，远程库与后台运维不进入离线壳。
- 砍掉不带走：独立 FastAPI 部署、PG checkpoint 服务依赖、shadow episodic memory 以及云端知识管理入口；这不表示所有非 OCR 的 AI 能力已经完成迁移。

## OCR Python 引擎：已裁定砍掉不带走

- `src/services/ocr.py` 是 Tesseract 路径，依赖 pytesseract、Pillow，中文/英文识别，PDF 路径使用 PyMuPDF；`src/api/routes/ocr.py` 是 API 入口。
- `src/document_pipeline` 共 21 Python 文件、约 3,880 行；不全是线上 OCR 引擎，还包含评测与身份校验基础设施。
- `document_pipeline/engines/rapidocr_ppocrv6.py` 明确是 benchmark-only 候选；另有 medium/tiny/bounded 变体，不能写成已上线替代 Tesseract。
- `pyproject.toml` 的 ocr extra 包含 pytesseract/PyMuPDF；document-ocr 和 ocr-benchmark 包含 ONNXRuntime 1.29.0、RapidOCR 3.9.2。
- 排除范围：Python OCR 执行、OCR API、专用引擎/模型资源及 benchmark 运行依赖不进入插件包。已有健康事实或指标属于身体数据，不能因砍 OCR 就一并删除。

## Pose 引擎：开放项，仅盘点

- `src/services/pose_estimator.py` 134 行为公共入口，`pose_geometry.py` 416 行计算关键点、角度/阈值与 findings，`pose_mechanism.py` 201 行负责固定机制校验和 landmark 提取，合计 751 行，不含测试和 posture analyzer。
- `pyproject.toml` pose extra 固定 MediaPipe 1.0.0、NumPy ≥2.5.3；mechanism 还依赖版本元数据、模型文件、SHA256 与 posture configuration，支持模型路径 override。
- 源码约束：Posture v2 缺失机制时 fail closed；请求路径不下载模型、不接受未验证缓存。机制验证成功但未检出人时，可以零几何指标继续定性 VLM 分析。
- `pose_estimator.py` 明确数值 metric 只能来自几何模块，不能让 VLM 编造角度；`posture_analyzer` 为其上层消费者。
- 当前壳没有接入 Python pose。去留、宿主执行方式、模型打包与资源成本仍开放，本盘点不作保留或删除裁决。

## 部署与外部依赖面

| 当前证据                                                                                                     | 离线插件边界                                                                                  |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `apps/api/internal/database/database.go`、`apps/api/go.mod` 的 PG/GORM；AI psycopg/pgvector 与 PG checkpoint | Postgres 服务必须从离线插件运行依赖中退役；身体数据由 SQLite 承担，其他状态迁移不能假定已完成 |
| Go captcha 的 Redis、AI pyproject 的 Redis、`docker/docker-compose.dev-infra.yml` 的 redis-dev               | Redis 服务及注册重放/远程缓存链不进入离线壳                                                   |
| auth middleware 的 Supabase JWT、Web authStore 的 Supabase session                                           | Supabase 账户、JWKS 网络链必须退出离线运行路径；宿主可信 profile 不能由 renderer 自报替代     |
| uploadstorage、dr 的 OSS 与服务器备份链                                                                      | OSS 凭据/云备份不带走；资产用宿主私有目录，备份删除由宿主协调停止 sidecar                     |
| dev-infra 的 litellm-gateway、AI OpenAI 依赖                                                                 | 不能要求插件自行启动 gateway 或携带服务端密钥；未来模型调用需宿主接口适配                     |
| `docker/docker-compose*.yml`、独立 Web/API/AI 服务                                                           | 独立应用部署保留在仓库；不作为离线插件安装前提                                                |
| `scripts/plugin/package.mjs`、`plugin/README.md`                                                             | 插件交付为预构建多平台二进制/UI 及逐文件 checksum 的 release archive，不允许安装时构建        |

## 插件壳实际落点与预期差异

| 核对项         | 实际路径与形态                                                                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| manifest       | 根 `manifest.json`：manifestVersion=1、id=bodysense.body、name=BodySense、version=0.1.0、publisher={id:bodysense}、engines.memoflowPluginApi=`>=1.0.0 <2.0.0`、platforms=[desktop]                              |
| 激活和 UI      | activation 是 page:body 加三个 tool: 名称的字符串数组；ui={entry:ui/index.html,bridge:memoflow/1}，不是推测的其他宿主草案形态                                                                                   |
| 权限           | capabilities.imports 为 goal.read:selected、task.propose、relation.link:selected、context.read:own、context.write:own、notification.emit:self；exports 为三项 plugin.bodysense.* 映射名                         |
| 贡献/网络/配置 | contributes.pages 的 body 页面路径为 /plugins/bodysense/body，cards 的 body-summary 使用 bodysense_assessment_get；settingsSchema 为禁止额外字段的 object；network 为 connectOrigins/resourceOrigins 两个空数组 |
| artifacts      | 声明 ui/index.html、context/schema.json、mcp/adapter.json；声明 UI 路径是构建产物，不是源码入口                                                                                                                 |
| Go 内核        | **实际 `apps/api/cmd/bodysense-kernel/main.go`，并非预期 `plugin/kernel/`**；复用 apps/api Go module；MCP SDK stdio，三个只读工具，支持 healthcheck、信号与 EOF 清理                                            |
| SQLite         | `apps/api/internal/localbody/service.go` + `schema.sql`，运行时 profile/body.sqlite；dataset 另在根 manifest 与 context/schema.json                                                                             |
| Web embed      | `apps/web/embed/index.html`、`apps/web/src/embed/main.tsx`、bridge.ts 等；配置 `apps/web/vite.embed.config.ts` 输出根 ui/                                                                                       |
| MCP adapter    | 根 `mcp/adapter.json`，并非 plugin/ 下；transport=stdio，binaryPattern=bin/{os}-{arch}/bodysense-kernel{exe}；传入 pluginDataDir/pluginAssetsDir 两个宿主路径，三项显式工具名映射                               |
| plugin/ 目录   | 当前是 `plugin/README.md` 的构建/宿主边界说明，不是全部实现容器                                                                                                                                                 |

`plugin/README.md` 明确 S1 manifest/bridge 序列化、S2 context.write、S3 supervisor、原生摘要卡、iframe 生命周期、Goal Relation、task proposal/outbox 等仍有宿主集成工作。
因此本分支已有本地存储、只读 MCP 与独立 embed 壳，不能据 manifest 权限声明推断上述宿主能力已闭环。
