# 独立域的后台任务

Astra 2 把任务的生命周期留在宿主。独立包提供单项处理器、并发上限、收尾和结果摘要。域包属于经审核的原生代码，具有 Node.js 进程权限，服务代理只约束经宿主接口发出的操作。请只安装可信来源的包。

## 支持范围

| 领域 | 可以创建队列任务的命令 |
| --- | --- |
| `music` | `get`、`batch`、`daily`、`liked`、`upgrade`、`cloud sync`、`subscribe add`、`subscribe run` |
| `comic` | `get` |
| `novel` | `get`、`index`、`subscribe run` |
| `jm` | `get`、`subscribe run` |

`bili` 使用自己的凭据代理、账号绑定和受控媒体服务。`steam login`、`steam up` 和 `steam idle start` 使用独立进程，管理方式见下文。

## 从旧宿主迁移

**原版 0.93.0 迁移。** 原安装请先使用[签名升级器](release-assets.md)。它会核对原入口和 74 个历史发行文件，保留所有已停止且可恢复的任务。仍在排队、执行或被其他进程占用的任务会阻止切换。签名的 2.0 发行包不包含旧执行器。保留原目录才可访问原版任务。

1. 先用 `astra plugin doctor --migration` 检查 `retained.available` 和 `retained.unmatched`，再用 `astra job legacy <完整ID>` 预检。原主体、创建时间、任务与任务项输入、原版代码、执行节点和当前插件都需匹配。正常执行产生的章节统计与进度不属于输入。旧版没有记录的外部账号仍需人工核对。
2. 只有原本机 owner 可以通过 `astra job legacy <完整ID> --confirm <完整ID>` 显式恢复。旧任务继续用旧宿主，不能把 2.0 的任务交给它。其他主体的旧任务保留记录，不能被当前 owner 冒领。恢复与放弃命令不能加入调度。配对设备也须核对目标、原执行节点和确认参数。
3. `--rollback` 只在刚迁移且任务、服务配置和调度仍兼容时切回旧入口。出现新版任务或已放弃记录、插件代变化、调度内容变更时拒绝直接切回。不能因为旧命令能读取记录，就让它代替新版处理权限与任务。

**已在 2.0 的本机实例。** 先在原实例执行 `astra jobs --domain novel`，必要时将领域名换成其他待迁移域。`astra plugin install novel --dry-run` 会在 `domainJobs.novel` 列出仍需处理的任务。历史音乐记录中没有 `domain` 的任务仍归入 `music`。安装前按计划确认摘要。

```sh
astra plugin install novel --dry-run
astra plugin install novel --accept-plan <planDigest>
astra plugin doctor novel
```

- 旧任务缺少原插件和依赖摘要时，插件拒绝接管。应留在原兼容版由发起人完成或恢复任务，再切换到独立包。
- 运行中、排队中或仍能恢复的任务会阻止移除插件。取消只停止执行，尚未完成的项仍然可恢复。小说和漫画即使章节齐全，也可能还需重试收尾。
- 确认不再恢复的已停止任务可以显式放弃。命令要求再次输入完整任务 ID，成功后保留记录、条目和已生成文件，永久关闭该任务的恢复入口。
- 共享数据库中的其他实例或其他主体必须回到原发起位置处理。旧记录没有实例信息时，兼容宿主沿用原始任务所有者信息。请先人工核对归属。

```sh
astra job <id> --items
astra job cancel <id>
astra job resume <id>
astra job abandon <完整ID> --confirm <完整ID>
```

最后两条命令分别用于继续剩余工作和永久结束恢复资格，按需要选择一条。轮换文件令牌后，旧任务不能借用新令牌恢复。原实例同一主体的有效新文件令牌仍可用于明确放弃。

## 身份、版本和执行顺序

1. 本机 owner 使用文件令牌发起任务。宿主在 `jobs.meta._astra` 中登记实例、主体和令牌 ID、原命令、宿主版本、注册表代号、插件与依赖版本及摘要、载荷版本。凭据原文不会写入该字段。
2. 只有当前调用创建的任务允许派发。宿主经隐藏子进程传递单次随机回执，库中只保存回执摘要。子进程从本机文件读取身份，核验回执、进程 ID 和排队状态，原子消费回执。直接运行 `_worker` 会被拒绝。
3. 当前注册表决定是否仍允许发起或恢复该命令。实际执行使用建单时的原代包及其完整依赖。原包或依赖缺失、被撤销、摘要不符、原命令丢失、宿主版本变化都会阻止恢复。可在原版本、原实例和原身份重新具备条件后重试。
4. 已开始的任务可在普通禁用后完成。处理下一项、报告进度、收尾和通知前都复核授权。队列 worker 使用受控服务发起的网络请求、响应流收尾、媒体工具调用、标签写入和资产登记也受复核。复核使用只读令牌查询，避免 SQLite 写事务内重复写入。撤权会阻止后续工作，已经提交到文件系统或外部系统的操作无法自动撤回。
5. 恢复使用条件更新抢单，并发请求最多成功一个。保留成功和跳过的条目，只重试剩余项。最终打包使用同一版本的处理器，写出产物前任务对外保持运行中。

## 订阅并发与失败恢复

`music`、`novel` 和 `jm` 的任务在建单事务中占用对应订阅。宿主核对订阅类型、目标、上次任务、上次检查时间和已处理内容。两个进程读到同一份订阅进度时，只有一个可以创建任务。占用失败会回滚，调用方会收到 `SUBSCRIPTION_BUSY` 或相应的订阅检查提示。

小说在成功生成 EPUB 后才推进章节进度，JM 按成功落盘或已存在的页回写。音乐保留原有的曲目列表快照。失败的项可以通过 `job resume` 补做。如果订阅已被移除、停用或新一轮任务已经接管，旧任务将无法覆盖最新的进度。确认无需恢复时，可显式放弃旧任务。

## Steam 登录和挂机

`steam login` 可以启动扫码进程，`steam up` 或 `steam idle start` 可以启动在线进程。只有这两类固定子命令、指定日志名和正常范围的登录超时允许派发。宿主在实例的 `plugins/steam-workers` 目录临时登记一次性启动回执，核验 PID、有效期、发起命令和精确版本。工作进程在登录及重连前复核权限，长时间运行期间每五秒复核一次。

活跃进程阻止禁用和卸载。请先用 `astra steam login status` 或 `astra steam idle status` 查看状态，再按需执行 `astra steam login cancel` 或 `astra steam idle stop`。登录和在线状态文件仍由 Steam 域维护。安装计划只展示进程类型、状态和版本信息。

## 多容器共享

共享状态卷的多个容器需要相同实例标记和数据库。`plugins/instance-id` 绑定逻辑实例，`plugins/execution-node` 额外绑定执行端的主机与进程编号空间。只有指定执行端能调度、创建或干预后台任务。查询端不会用本地 PID 探测和中断其他容器的进程。没有标记的普通单机沿用原来的实例识别方式。标记损坏、文件链接或缺失执行端时拒绝危险操作。

容器重建可能变更节点身份。先确认旧端已下线且无在途任务、调度和 Steam 进程，再用签名升级器和 `--shared-home --rebind-node` 预览并确认。保留逻辑实例 ID 和当前插件开关。支持用 `node scripts/verify-shared.mjs <候选入口>` 在本机临时 PostgreSQL 集群做并发复验。

## 隔离验证

安装主仓和插件仓依赖，构建精简入口并在插件仓准备本地索引。需要 Node.js 24 或更高版本和 PATH 中的 FFmpeg。

```sh
# 在 astra-plugins 仓库中
npm run pack:local -- <新目录> music comic novel jm steam

# 在 astra-cli 仓库中
node --test tests/plugin-domain-jobs.test.ts tests/jobs-finalize.test.ts tests/jobs-unified.test.ts tests/jm-jobs.test.ts tests/plugin-bili.test.ts
node scripts/verify-domain-jobs.mjs <精简入口astra.mjs> <本地index.json> <临时目录> <astra-plugins源码目录> [--with-postgres]
```

集成脚本使用独立的 `ASTRA_HOME`、临时文件令牌、SQLite、真实后台进程和合成素材。五个原包都经过计划确认和隐藏入口检查。音乐通过静音文件验证曲库去重，漫画与小说使用内存 HTTP 响应生成测试 CBZ 和 EPUB。JM 与 Steam 在临时源码副本中替换传输客户端，经插件仓的构建器生成另一个仅供测试的版本。脚本验证两类进程、凭据复核、取消、重试和卸载保护，禁止网络外联。它不验证真实账号、远端可用性、付费内容或生产数据库。

传入 `--with-postgres` 还会使用 PATH 中的 `initdb` 和 `pg_ctl` 创建临时 PostgreSQL 集群，只监听本次测试分配的回环端口。脚本在空集群中执行 `db migrate`，重复并发订阅、部分失败、恢复和进度回写验证，结束后关闭集群。只测 PostgreSQL 可传 `--postgres-only`。
