# pi-durable-postgres

Pi Durable 的 PostgreSQL 存储适配器，支持智能体会话、任务和文档的事务性持久化。

本项目实现了 Pi Durable 1.8.0 的 [`Storage` 契约](https://github.com/earendil-works/pi/blob/10724db88/packages/durable/src/types.ts#L1379)，遵循上游定义的提交顺序、原子性、持久化回执、ID 分配与查询行为。每个逻辑存储实例都可直接传给 `Harness.open()`。

兼容性以真实 PostgreSQL 上通过 Pi Durable 未修改的官方存储一致性测试为准。

## 使用方式

需要 Node.js 24 或更高版本，以及 Pi Durable 1.8.x（当前测试基线为 1.8.0）。先创建 PostgreSQL 连接池，再为每个 Harness 打开一个逻辑存储实例。一个 Harness 可以包含根对话、子对话和分支，由应用决定何时使用独立的 Harness。

```ts
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import { openPostgresStorage } from '@yunzhen/pi-durable-postgres'
import { Pool } from 'pg'

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const storage = await openPostgresStorage({
  pool,
  namespace: 'my-app',
  storageKey: 'session-123',
})
const context = BACKGROUND_CONTEXT
const harness = await Harness.open(storage, {
  models: createModels(),
  registry: createRegistry(),
}, context)

// 配置模型供应商后，即可使用 Harness。

await harness.close(context)
await pool.end()
```

首次打开时，适配器会在当前 PostgreSQL schema 中初始化带版本管理的表。请使用专用 schema，并为适配器使用的数据库角色授予建表和访问权限。重开逻辑存储时，沿用同一 schema、`namespace` 和 `storageKey`。不同存储键共用一套表，数据和 ID 分配各自独立。连接池由调用方管理，可以在多个 Harness 之间共享。

如果应用为每个应用会话分配一个 Harness，可以直接用会话 ID 作为 `storageKey`。每个逻辑存储同一时间最多由一个可写 Harness 使用。适配器通过数据库行锁串行处理同一存储的提交，应用负责协调由哪个进程运行 Harness、何时允许其他进程接管。从 SQLite 迁移应用数据和会话鉴权也由应用负责。

## 开发与验证

```sh
pnpm install --frozen-lockfile
pnpm run ci
```

CI 使用 ESLint 检查代码风格与规则，用 tsrs 检查类型，用 Knip 检查未使用的代码和依赖，并运行 Vitest 测试。tsdown 负责构建库和类型声明，并通过 publint 校验打包配置。

Vitest 在真实 PostgreSQL 上运行完整的 Pi Durable 官方存储一致性测试。测试沿用上游 SQLite 的两种方式，分别验证连续使用，以及每次提交后关闭并重开存储。默认通过 `embedded-postgres` 启动临时实例。也可以设置 `TEST_DATABASE_URL`，使用允许创建临时测试 schema 的现有 PostgreSQL 服务。集成测试还会验证 Harness 重开后的数据读取，以及不同存储之间的数据隔离。

崩溃恢复测试始终使用专用的临时 PostgreSQL 集群。在 POSIX 系统上，测试会在事务执行期间立即停止数据库，用同一数据目录重启，并确认已返回回执的提交在 WAL 恢复后仍可读取，未完成事务的写入已被撤销。

多进程测试让两个独立的 Node.js 进程连接同一个临时 PostgreSQL 集群，验证它们可以同时写入不同的存储键，并在原写入进程退出后接续同一个存储键。测试会检查记录内容、ID 分配和提交回执。
