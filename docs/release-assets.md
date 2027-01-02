# Astra CLI 2.8.5 发行包

升级宿主保持原主库和插件注册状态。storage 0.1.3 需从正式签名源另装，最低宿主为 2.8.5。先在未加装插件的状态下核对身份、任务、插件数及既有批准，保存对应的程序与状态备份。随后按插件使用文档配置独立的 PostgreSQL 16 目录实例，并在同一运行环境中单独预览和批准。验收通过前不要恢复调度。

**回退限制**　2.8.4 无法加载 storage 0.1.3。加装后插件代次和原升级记录不再一致，直接回切入口或仅卸载插件都不能恢复原快照。需先停用相关调用，按已核验的完整备份和变更记录协调恢复匹配的程序、宿主状态与连接配置。若有新任务或注册变化，应先核对差异，禁止覆盖新状态。独立目录库不随宿主降级。

- 从 2.8.0 起，CLI 发行签名改用独立的 NAS 公钥。首次升级请通过独立可信渠道核对公钥指纹 `737ae75bf435a3e8c60bb59145b5b5bfbdc39ed3e242e7268bbce09015b367ed`，再用新版源码验签。旧密钥未交叉签署本次迁移，当时插件签发者不变。

从 CLI 2.8.4 起，正式插件索引 1–14 沿用原公钥，15 起只接受 NAS 独立插件公钥（SHA-256 `2d4c90ac3cdd940a91599ea299fb3255d97c100be9a09603a3360993438009a2`）。预览索引从序号 3 切换。新公钥由已签名的 CLI 分发。升级后仍能验证历史安装和完整包内的 stable-3。旧版无法验证新签名，先升级宿主再刷新索引。回退旧宿主时，如已缓存新索引，需同时恢复升级前匹配的插件状态和数据备份。原有个人信任记录不会自动扩大，确认后可先执行 `plugin trust strict` 再执行 `plugin trust official`。

需要 Node.js 24 或更高版本。两种压缩包提供相同的宿主、身份管理、调度和插件管理。完整包另外包含 `stable-3` 的 28 个离线插件包、签名索引和校验表。解压不会安装插件。

## 先验签，再解压

从 [Astra CLI 官方发布页](https://github.com/SakuraChiyo0v0/astra-cli/releases) 下载两个压缩包、`upgrade.mjs`、`SHA256SUMS` 和 `release-signature.json`，保留原文件名，单独放入空目录 `assets`。仅核对 SHA256SUMS 无法确认签发者。

在来源可信、与下载版本一致的 Astra CLI 源码目录执行以下命令。假设 `assets` 位于该目录的上一级。验签工具使用源码内置公钥核对四份资产、两个包内的宿主、插件索引和所有插件。它只读取文件，不运行下载的代码。

```sh
npm ci --ignore-scripts
node scripts/verify-release.mjs ../assets ../assets/release-signature.json
```

只有验签成功才继续。在 `assets` 旁边另建空目录 `unpacked`，选择一个压缩包解压到里面。**升级旧实例必须使用完整包。** 不要合并两种压缩包，也不要覆盖旧安装。后续从 `unpacked` 运行包内的 `upgrade.mjs`，保留外面的签名文件。

## 从 2.0.0、2.1.0、2.2.0、2.2.1、2.3.0、2.3.1、2.4.0、2.5.0、2.6.0、2.6.1、2.6.2、2.7.0、2.7.1、2.7.2、2.8.0、2.8.1 或 2.8.4 升级

如果完整安装后更新或追加过正式签名的稳定通道插件（例如同时装了 `bili-music-sync` 和 `vrcx`），请在预览、确认、回退和恢复时都加 `--updated-plugins`。升级器核对第一代注册记录与原收据、后续每代变更及对应的签名索引、当前文件与依赖。新增包不再限定名称和个数。升级前后的宿主都要能完整加载当前清单。保留原来的插件和表读取授权，不用离线包覆盖已更新的插件。请核对预览中的 `pluginGeneration`、`packages`、`prior` 和 `enabledSchedules`。回退和恢复须匹配升级时的注册状态。缺少索引、插件被撤销、删除旧包、开关变化、出现本地开发包或记录不一致时停止，保留现场。

从 2.3.0、2.3.1、2.4.0、2.5.0、2.6.0、2.6.1、2.6.2、2.7.0、2.7.1、2.7.2、2.8.0、2.8.1 或 2.8.4 使用 `--updated-plugins` 升级时，预览中的 `completedJobs` 是能原样保留的已完成插件任务数。必须全部由同一已核验版本创建。若从更早版本继承，必须与历次升级收据记载的来源、任务数和完整摘要逐次匹配，原程序树和入口备份也必须完好，任务及子项已结束且无失败项，原主体、实例、执行节点、命令、插件和依赖仍能核实。升级器把这些记录的摘要写入本次切换收据。除下述显式保留情况外，出现被放弃或可恢复的任务、绑定不符，或在回退、恢复前记录已变化时，升级器会停止。不要删除历史记录来通过检查。

完整实例在原宿主上恰有一条因 WORKER_ERROR 中断的音乐订阅，且进程已退出、全部子项仍排队并无输出时，可在 --updated-plugins 基础上加 --retain-interrupted-jobs。预览核对 interruptedJobs 为 1 和 queuedItems 数量，确认、回退、恢复时沿用同样参数。保留原订阅和旧程序树，任务仍绑定原宿主。跨版本保留时，每次升级保存的中断任务摘要、原始收据、程序树和回退入口必须逐一匹配。切换不会重试任务。任务或订阅目标变化后需重新核实，旧计划失效。

若有一条 B 站合集订阅的最近任务全部失败（允许同一订阅在更早版本另有一次已由旧收据确认的整批失败），可用 `--updated-plugins --retain-failed-bili` 原样保留。只接受已退出的进程，所有子项均须失败、有错误且没有输出路径。升级器会核对执行节点、主体、账号、原插件绑定、订阅和每一项的摘要。可与上述音乐任务参数合用。预览中核对 `failedBiliItems`，确认、回退及恢复时沿用相同参数。保留不触发重试，任务仍绑定原版本。较早的失败必须与此前的迁移收据完全匹配，且与最新失败属于同一个主体和订阅，时间不重叠。其他指针或记录变化会阻止切换。运行中的 Steam 挂机等进程须先正常结束。

对于 2.2.x、2.3.x、2.4.0、2.5.0、2.6.0、2.6.1、2.6.2、2.7.0、2.7.1、2.7.2、2.8.0、2.8.1 或 2.8.4 的完整实例，若安装后仅新增了名为 `bili-music-sync`、命令为 `bili-music-sync run --due` 且由本机 owner 绑定的调度，请同时使用 `--updated-plugins --retain-music-schedule`。在预览中核对 `musicSchedule.intervalMin` 和 `musicSchedule.enabled`，确认、回退和恢复时沿用相同参数。其他调度及身份绑定必须与原收据一致。若只删除过一条没有身份绑定的旧调度，在预览、确认、回退和恢复中均传入同一份 `--removed-schedule-proof 绝对路径`。私有 JSON 文件包含原始收据对应的 schedules（按名称排序的名称、命令、间隔、启用标志、所有者、创建时间数组）、bindings（名称、创建时间、主体数组）和 removed（已删除名称）。完整清单和去掉该行后的清单须分别匹配原收据及当前库，额外的音乐调度单独核对。证明文件按私密备份保护。升级不会创建、修改或启用调度。

若此前删除过一条未绑定的调度，可用 `--updated-plugins --removed-schedule-proof <绝对路径>` 提供本机历史快照。文件中的 `schedules` 和 `bindings` 必须还原原始收据摘要，`removed` 指定已删除的名称。若另有调度从开改为关，在同一文件的 `disabled` 数组中逐一列明，在预览中核对 `disabledSchedules` 数量。验证只读取记录，不写调度。重新启用、改动命令或周期、缺少历史记录都会阻止切换。回退和恢复沿用同一份证明。

使用完整包，保留原程序目录、状态目录和原安装参数。下方示例中的路径应替换为实际目录。原安装的 `upgrade-v2.json` 收据、当前插件及其依赖、调度定义和共享节点绑定必须通过检查。只支持原版入口和已完成的安装。未加 `--updated-plugins` 时，完整安装允许 GitHub 1.1.0（stable-4）和 VR 1.1.0（stable-5）各一次独立更新。升级器核对更新包的版本、摘要和签名批次，按原版本还原清单摘要，与首装收据比对，拒绝额外的代数变更。升级器保留原收据和原版程序，记录已验证的旧入口供回退，不重新安装插件或配对设备。

先停止写入并备份，再按下方步骤预览和确认。计划中的 `prior` 应匹配当前宿主版本。共享节点沿用 `--shared-home`，只读程序卷先在挂载源预置新版本目录并加 `--prepare-only`。确认后核对 `activateSha256` 再切换入口。回退使用原参数加 `--rollback`，重新启用加 `--resume`。回退前检查旧版的设备名单、角色和令牌。旧版仍会读取历史授权，回退期间限制外部连接。

**从 2.7.0 起不兼容旧权限配置。** 核对旧客户端并停用不再使用的账号。升级后用 `astra mcp devices` 查看旧设备，按[迁移步骤](MCP.md#从旧版迁移)逐台确认。旧角色、命令授权和共享审批不会为新版本提供访问权。

## 新装或迁移

先确定三个绝对路径。`--signature` 指向签名文件，`--target` 指向将放置顶层 `astra.mjs` 的程序目录，`--home` 指向保存身份、数据库配置、插件和任务状态的私人目录。解压、程序和状态目录必须彼此独立，不能相互包含或经过链接。

- 新装使用全新的或空的程序和状态目录。升级器会自动初始化本机身份，不需要手工生成或显示令牌。默认只装宿主。要一次安装 28 个包，请使用完整包并加 `--preset full`。
- 首次从未修改的官方 0.93.0 迁移时，使用以下流程。将下方程序和状态路径改成旧实例的实际目录，确认原有本机身份可用。迁移固定使用完整预设，保留旧版本、入口备份和可识别的已停止任务，不自动恢复任务。
- 在旧实例上预览前，先停止外部调度、常驻服务和写入方，等队列和正在执行的任务结束。备份程序目录、状态目录及独立数据库，并确认能恢复。预览不会切换入口或安装插件，但使用已有身份检查时可能更新最近使用时间。
- 请使用干净终端。升级器拒绝环境变量 `ASTRA_TOKEN`、`ASTRA_DB_URL`、`ASTRA_PLUGIN_HOME`、`ASTRA_PLUGIN_STORE` 或 `ASTRA_PLUGIN_INDEX` 覆盖目标配置。若旧实例依赖这些变量，先核实原数据库、插件存储和身份，避免切换到其他实例。

在 `unpacked` 目录选择一套命令。**先只运行预览**，核对 `data.action`、`data.preset`、包和权限、已保留任务数和启用的调度数。确认后用 `data.planDigest` 替换 `PLAN_DIGEST` 再执行下一条。两次运行保留相同参数。

### PowerShell

```powershell
$signature = (Resolve-Path -LiteralPath '../assets/release-signature.json').Path
$target = Join-Path $HOME 'astra-2/bin'
$env:ASTRA_HOME = Join-Path $HOME 'astra-2/state'
$entry = Join-Path $target 'astra.mjs'
$offline = Join-Path $PWD.Path 'plugins'
$installArgs = @('--signature', $signature, '--target', $target, '--home', $env:ASTRA_HOME)
node ./upgrade.mjs @installArgs --dry-run
```

```powershell
node ./upgrade.mjs @installArgs --accept-plan PLAN_DIGEST
```

### macOS 和 Linux

```sh
signature="$(cd ../assets && pwd -P)/release-signature.json"
target="$HOME/astra-2/bin"
export ASTRA_HOME="$HOME/astra-2/state"
entry="$target/astra.mjs"
offline="$(pwd -P)/plugins"
node ./upgrade.mjs --signature "$signature" --target "$target" --home "$ASTRA_HOME" --dry-run
```

```sh
node ./upgrade.mjs --signature "$signature" --target "$target" --home "$ASTRA_HOME" --accept-plan PLAN_DIGEST
```

### 检查实际入口

确认结果中 `data.active` 为 `2.8.5` 且 `data.healthy` 为 `true`。用同一终端从新程序目录核对版本、插件和帮助。后续运行也要指定同一个 `ASTRA_HOME`，再按需恢复服务与调度。状态目录和备份含私密数据，请勿分享。

```sh
node "$entry" --version
node "$entry" plugin list
node "$entry" plugin doctor
node "$entry" help
```

## 按需安装、更新和开关

本机所有者可用 `node "$entry" plugin trust` 查看模式。默认严格。明确接受官方正式原生域以宿主进程权限运行后，可用 `node "$entry" plugin trust official` 简化日常安装和兼容更新。它不会授予服务访问或表读取权限。切回 `plugin trust strict` 只影响后续操作。

只装了宿主时可以单独安装 Bilibili。完整包的 `$offline` 已在上文设置，指向解压目录中的 `plugins`。使用精简包或需要联网时，两条命令均省略 `--offline "$offline"`，从官方签名源获取插件。

```sh
node "$entry" plugin install bili --offline "$offline" --dry-run
```

核对 `data.packages` 中的 `bili` 和画质、分 P 依赖 `bili-media`，以及 `data.needsApproval` 和命令变化。用这次的 `data.planDigest` 确认安装。升级器和插件管理命令的摘要不能混用。

```sh
node "$entry" plugin install bili --offline "$offline" --accept-plan PLAN_DIGEST
node "$entry" plugin doctor bili
node "$entry" help bili
```

- 只想安装文件时，两步都加 `--disabled`。用 `plugin enable bili` 或 `plugin disable bili` 控制新调用，`plugin info bili` 查看来源、权限和依赖。
- `plugin update bili --dry-run` 可预览在线更新。离线索引过期或落后于本机见过的序号时，换用最新正式签名包或在线源。历史发行物可继续验签，安装仍会检查索引时效。
- 原生插件与宿主进程共享系统权限。只安装信任的插件。第三方账号需要单独登录。
- [配对设备](MCP.md#首次配对)可以调用全部公开业务与管理命令。升级器不会改名单或自动配对。交付文件和备份请按凭据保护。

## 安装中断

升级器先在状态目录内写入 `plugins/upgrade-v2.json` 收据，再预置程序版本。若空间不足或文件被占用，保留原有版本和状态，排除故障后使用同一份资产和原参数重新预览。未完成收据会使上一次确认摘要失效。Windows 只对短暂占用的原子改名做有限重试。

若旧实例的收据已经就绪而入口仍在 0.93.0，可使用 `--resume` 重新预览。异常终止后若仍有升级锁，先确认所有节点的安装进程均已退出，保留现场备份，将残留的 `plugins/upgrade-v2.lock` 移到备份目录，再重新预览。切勿在进程仍运行时移走锁。遇到摘要不符或未知非空目录需核对备份，不能直接删除收据或覆盖现有数据。

## 回退、只读挂载与共享实例

- **入口回退**适用于从 0.93.0、2.0.0、2.1.0、2.2.0、2.2.1、2.3.0、2.3.1、2.4.0、2.5.0、2.6.0、2.6.1、2.6.2、2.7.0、2.7.1、2.7.2、2.8.0、2.8.1 或 2.8.4 升级的实例，回到本次升级的来源版本。先停服并备份，沿用原升级参数，在预览和确认步骤都加 `--rollback`。重新切回 2.8.4 时改用 `--resume` 并重新核对计划。出现未经此次兼容性核验的插件清单、开关或注册代号变化，或有新增可恢复任务时，会拒绝切换。回退只切换程序入口，不撤销业务写入或恢复数据库。
- **只读程序挂载**仅适用于已预置相同 `releases/2.8.5` 版本目录的旧实例。加 `--prepare-only` 后仍会准备状态和插件，但不会替换程序入口。由部署方核对 `data.activateSha256`，在挂载来源切换到相符的入口，再从实际服务环境验证版本。
- **多个节点共享状态目录**时，首次操作和后续操作均需指定 `--shared-home`。同一时间只允许绑定的节点执行任务。只有先从外部确认旧容器已离线、没有遗留进程，才可在接管节点使用 `--shared-home --rebind-node` 预览和确认重新绑定。不要让两个执行器同时工作。
- Linux 节点同时核对 PID 命名空间、系统启动标识和 PID 1 的启动时刻。容器重建或主机重启后，原执行权不会因为同名或编号复用而自动继承。工作节点需要能读取 `/proc/self/ns/pid`、`/proc/sys/kernel/random/boot_id` 和 `/proc/1/stat`。
- 出现 `UPGRADE_STALE` 时重新预览。`UPGRADE_BUSY` 或 `UPGRADE_BLOCKED` 表示需要检查写入方、任务、身份和插件状态。若校验或切换失败，保留旧版本、原令牌和迁移记录，先检查实际入口和备份，不要强删锁或修改摘要。
