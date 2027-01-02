# Astra 插件指南

Astra 2.0 默认从[独立插件仓](https://github.com/SakuraChiyo0v0/astra-plugins)的 [stable 分支](https://raw.githubusercontent.com/SakuraChiyo0v0/astra-plugins/refs/heads/stable/registry/stable.json)读取已签名索引。正式批次 [stable-3](https://github.com/SakuraChiyo0v0/astra-plugins/releases/tag/stable-3) 提供 28 个可安装包。安装和迁移请先阅读[发行指南](release-assets.md)。

## 个人使用

[配对个人设备](MCP.md#首次配对)后，新启用的插件自动可用。例子用 `astra` 代表安装目录中的 `node astra.mjs`。先确认 `ASTRA_HOME` 指向自己的实例，并使用本机文件所有者身份。

```sh
astra plugin trust
astra plugin trust official
astra plugin install steam
astra plugin info steam
```

第二步是一次明确的信任选择。它允许内置发行公钥签发的 stable 正式原生域以宿主权限运行，包括访问本机和网络。签名、撤销、依赖与包摘要校验仍然执行。**信任只覆盖当前插件目录**，共用该目录的宿主共用选择。首次读取数据库表、B 站凭据代理、跨插件调用和独立状态仍需确认。既有平台的登录要求不变。

交互式终端在 stderr 集中列出需确认的变化，输入 `y` 后再校验同一份计划。默认严格模式、非交互脚本以及需要留档时，使用下文的预览和摘要确认。用 `astra plugin trust strict` 恢复严格策略，已安装的包和设备配对保持不变。

兼容更新需能验证原始签名批次，主包及依赖均为启用的正式包，版本不倒退且不跨主版本，除版本号外的清单和命令描述不变。表读取授权仍绑定具体包。用 `plugin update <id> --dry-run` 查看变更和 `needsApproval`。

## 选择功能

下表是 2.8.5 宿主搭配完整离线包 stable-3 的公开命令数。在线签名索引可能包含更多包。

| 空白实例 | 公开命令 | 用途 |
|---|---:|---|
| 核心 | 77 | 身份、配置、数据、调度、任务、MCP、插件管理 |
| `--preset maps` | 80 | BeatSaver |
| `--preset video` | 129 | Bilibili、媒体处理和分 P、画质库 |
| `--preset desktop` | 259 | 常用桌面组合 |
| `--preset nas` | 245 | 常用 NAS 组合 |
| `--preset full` | 417 | 核心及 340 条业务命令 |

预设只补缺失项，已安装插件保留当前版本和开关。`plugin search` 显示本次索引的预设。`cloud` 必须有 `quark`，`media` 在没有 `device` 时仍可做本地媒体处理。`bili-media` 是 `bili` 的硬依赖，安装时一并解析。查看反向依赖用 `plugin info <id>`。

## 在已初始化的实例中按需安装

示例假设使用 PowerShell，程序根目录是当前目录，`ASTRA_HOME` 指向该实例且已初始化文件身份。用 `--dry-run` 核对计划后，再单独确认同一操作。不要把计划摘要固定到脚本中。

```powershell
$bin = (Resolve-Path ./astra.mjs).Path
node $bin version
node $bin plugin search bili
$plan = node $bin plugin install bili --dry-run | ConvertFrom-Json
if (-not $plan.ok) { throw $plan.error.code }
$plan.data | ConvertTo-Json -Depth 10
```

完整包可使用离线目录。两次命令都加上 `--offline <解压目录下的 plugins 绝对路径>`。包文件、发行通道、期限、索引代数、历史记录和撤销状态都需通过校验。离线安装会拒绝已过期索引，已经安装的插件日常调用无需联网刷新。完整包包含当前 28 个包，BeatSaver 的 1.1.0 历史归档需另从官方源获取。

## 切换和维护

在独立测试实例中可安装 `beatsaver@1.1.0`，再执行 `plugin update beatsaver` 和 `plugin rollback beatsaver --to 1.1.0`。每步可先预览并附上相同参数确认。回退只使用已经验证且仍在本地的历史版本，之前失效的服务批准不会因回退恢复。

## 十四个插件管理入口

本机所有者和已配对设备都可以使用以下命令。安装或启用后，插件的公开命令和参数自动出现在 MCP 目录中。

| `plugin` 子命令 | 说明 |
|---|---|
| `trust [official\|strict]` | 查询或切换本实例对官方正式源的信任 |
| `new <id>` | 在当前可信插件源码仓中生成模板，保留已有目录 |
| `dev <id> [--fixture 名称] [-- 命令与参数]` | 用模拟数据直接运行命令源码 |
| `test <id>` | 验证构建契约，执行可用的插件测试 |
| `list` | 读取当前生效代、版本、开关、实际可执行状态、阻塞原因和已退役的旧提供方 |
| `info <id>` | 查看包摘要、入口、命令、声明的权限、依赖和反向依赖 |
| `search [关键词]` | 查看索引来源、版本、运行时兼容性、撤销与预设。缺少兼容性声明的开发包显示 null，安装时重验包清单 |
| `doctor [id]` | 复验本地注册库、文件摘要、兼容性和依赖。用 `healthy` 判断检查结果，`--migration` 另报运行状态与调度摘要。注册库不可读时返回错误 |
| `install <id>[@版本]` | 选定精确版本或最高兼容稳定版并默认启用。`--disabled` 只安装。`--preset maps` 安装缺少的预设项 |
| `disable <id>` | 隐藏命令并拒绝新调用，保留历史包和设置。有启用中的依赖方时拒绝 |
| `enable <id>` | 再检查包、入口和依赖。需要的依赖未启用时先处理依赖 |
| `update <id>[@版本]` | 升级一个已安装插件，保留原开关。禁止用 update 降级 |
| `rollback <id> --to <版本>` | 从本机已安装历史恢复仍在库中的版本，重验文件和权限。可断开索引使用 |
| `remove <id>` | 从当前清单移除，保留历史文件、数据和设置。已替换的旧实现继续保持退役 |

安装、更新、启用、停用、回退和移除均接受 `--dry-run` 和 `--accept-plan <摘要>`。预览仅检查归档与元数据，不运行入口、写入包目录或发布新代。检查 `packages`、`needsApproval`、`addedCommands`、`removedCommands` 和 `planDigest`。目录变动、活跃代变化、索引或所选产物变化会使旧确认失效。同状态重复操作不增加代数。

## Bilibili 与登录

沿用上面 `plugin install bili --dry-run` 的计划。该插件单独提供 44 条公开命令，分 P 和画质由独立库负责。完整升级后可直接检查 `plugin doctor bili`，无需重复安装。

在空实例中应看到两个包、44 条新增命令，以及凭据、媒体、任务等能力提示。核对来源和两个 SHA-256 后，单独确认这一份计划。

```powershell
node $bin plugin install bili --accept-plan $plan.data.planDigest
node $bin plugin doctor bili
node $bin help bili
node $bin bili account
node $bin bili info BV17x411w7KC
```

最后一条会访问公开接口。`auth owner-token` 初始化本地 Astra 身份。B 站登录由 `bili login start` 和 `bili login poll` 完成，`login` 查看会话状态，`login clear bili` 清除这个实例的 B 站会话。扫码二维码、会话、令牌目录和备份都需按凭据保管。不要把生产会话复制到试用目录。

| 目标 | 操作与结果 |
|---|---|
| 暂停和恢复 | `plugin disable bili` 隐藏命令并阻止新任务、恢复和定时调用。`plugin enable bili` 重新启用。已运行的普通任务可收尾，撤权仍生效 |
| 查看依赖 | `plugin info bili` 查看版本和摘要。启用期间不能直接禁用或移除 `bili-media`。无 Music 插件时也能使用宿主管理的音频目录 |
| 管理任务 | `jobs --domain bili`、`plugin doctor bili` 查看任务和版本。`job resume <id>` 复核原账号、令牌、任务协议、处理器与依赖 |
| 管理调度 | 在隔离目录用 `schedule add sample --every 6h --cmd "bili info BV17x411w7KC" --disabled` 创建停用计划。`schedule enable sample` 后可用 `schedule run sample` 手动验证，`schedule remove sample` 删除。不会自动注册系统定时器 |
| 旧任务 | 已有 0.93.0 的部署请用签名升级器。运行中或排队任务阻止切换，原版休眠任务保留原绑定。用 `job legacy <ID>` 预检，不会自动运行 |
| 移除与重装 | 先用 `plugin remove bili --dry-run` 检查任务，再移除主包和未被依赖的库。保留业务数据、会话与历史版本，同版本只可重装相同摘要 |

已配对设备使用本机所有者的 B 站账号。历史查询读取当前账号的个人归档，写入前请核对目标。

`backup` 的回执记录插件代、包摘要、配置与文件摘要。SQLite 的 `backup restore` 只在同一实例、收据和业务表结构匹配时恢复业务表，保留恢复前副本和当前的授权、插件、会话、任务、订阅、调度及审计记录。不要在任务执行中恢复。PostgreSQL 的业务库需由数据库工具另行备份与恢复。更多验证及回退限制见 [P4 实施记录](归档/2026-12-28%20Astra%20插件化%20P4.md)。

## 跨插件调用与状态（SDK 1.3，宿主 2.2 起）

普通提供方用 `exposes: ["labels upper"]` 声明本包的公开命令。调用方同时填写 `dependencies: {"labels": "^1.0.0"}` 和 `calls: ["labels upper"]`。要求宿主版本不低于 2.2，并在 release.json 声明 SDK ^1.3.0。命令的参数和 data 是提供方契约，破坏兼容性时升级主版本。

```ts
const value = await ctx.services.call!('labels upper', ['--', text])
```

- 宿主管理的原生域和 B 站走审核清单。首批允许 bili collection、bili info（不含 probe）、music search 和 llm chat。模型调用可能收费。普通提供方不可同时声明 calls、state、exports 或 hooks。
- 宿主在当前代验证直接依赖和可用命令，重新检查文件 owner、执行节点、授权和参数。调用复用目标自己的处理器及取消信号。不会启动新的 CLI。声明 calls 时走命令接口，不注入依赖的 library。
- 独立状态用 `"state": true`。先调用 `ctx.services.state!.read()` 获取 revision 和 value，再用 `await ctx.services.state!.write(revision, value)` 写入。初始版本 0，空值 null。单插件最多 8 MiB，冲突返回 PLUGIN_STATE_CHANGED。状态保存在插件根目录 documents.sqlite，按插件 ID 分区，停用或移除保留。备份时一并覆盖此文件。
- 普通插件仍在宿主进程运行。声明和校验不能隔离不可信代码。安装预览会列出接口、依赖和新增授权，回退不能恢复已撤下的调用权限。

## 为独立插件审批表读取权限（SDK 1.4）

命令插件可以在 `plugin.json` 中列出需要读取的 PostgreSQL 普通表。以独立的 `vrcx` 为例，宿主不需要登记插件名。

```json
{
  "permissions": [
    "database.read:vrcx_sakura_dataset.records",
    "database.read:vrcx_sakura_dataset.changes"
  ]
}
```

**审批单位是整张表，包含全部行和列。** 例如 `changes` 可以包含与当前查询无关的历史记录。只给信任的包授权。插件是同进程的 Node.js 原生代码，这套审批限制宿主提供的数据库服务，无法隔离恶意代码。生产实例还应使用权限最小化的数据库账号。

### 核对与撤销

在能提供该包的实例上，用本机文件来源的 owner 执行 `astra plugin install vrcx --dry-run`。核对 `data.source`、`data.packages` 中的版本、摘要和 `permissions`，再看 `data.needsApproval` 和新增的命令。`permissionsApprovedAfter` 表示应用计划后的状态。若不接受其中任何一项，停止即可。

确认后运行 `astra plugin install vrcx --accept-plan <本次的 planDigest>`。在严格模式或非交互终端中缺少确认会返回 `PLUGIN_APPROVAL_REQUIRED`。计划改变时旧摘要失效。用 `astra plugin info vrcx` 查看 `permissionsApproved`。禁用或移除会撤销授权，重新启用、换包或回退到需要读取权限的版本时必须重新确认。表读取服务需要本机文件 owner 身份，包含已配对的个人设备。

已配对设备可以使用启用的 `vrcx` 插件提供的全部命令和参数。请勿把设备令牌作为只读查询凭据分发。

### 开发约束

- 在 `release.json` 声明 `"sdk": "^1.4.0"`。将 `requires.astra` 设为 `>=2.3.0 <3`。Astra 2.2 系列使用 SDK 1.3。
- 每包声明 1 到 16 张不同的表，使用小写 `schema.table`。不接受通配符、系统模式、视图、分区父表或写入权限。授权不扩展到继承子表。旧插件无需增加 `permissions`。
- 读取插件只提供独立命令。`capabilities`、`hooks`、`dependencies` 留空，不声明 `state`、`calls`、`exposes`、`exports` 或可选依赖。
- 宿主提供 `ctx.services.database.read`。请求明确列出字段和行数上限，可按 [DatabaseQuery](../src/core/plugins/sdk/index.ts) 过滤、排序、聚合或按同名列关联另一张已批准的表。宿主生成参数化 SQL，接口不接受原始 SQL，也不返回连接串。
- 每次调用在同一只读事务中执行 1 到 4 条查询，每条最多返回 1,000 行、4 MiB，单条语句超时 15 秒。

```ts
const db = ctx.services.database
if (!db) return ctx.fail('FORBIDDEN', '需要本机所有者批准表读取权限')
const { results: [rows] } = await db.read([{
  from: 'vrcx_sakura_dataset.records',
  select: { revision: { column: 'revision' } },
  descending: ['revision'],
  limit: 10,
}])
return { data: rows }
```

在插件仓运行 `npm run pack:local -- .artifacts/vrcx-test vrcx`，然后在主仓运行以下命令。将最后一个参数替换为本地生成的索引路径。验证脚本需要 PATH 中有 `initdb` 和 `pg_ctl`，使用临时实例、仅监听回环地址的 PostgreSQL 和合成数据。

```sh
npm run build:core
node scripts/verify-database-plugin.mjs .data/build/core/astra.mjs ../astra-plugins/.artifacts/vrcx-test/index.json
# 验证已配对设备的访问时传入含 index.json 和正式 vrcx 包的已签名目录
node scripts/verify-database-plugin.mjs .data/build/core/astra.mjs ../stable-7
```

### 为 storage 绑定独立的只读目录库

从 Astra 2.8.5 和 storage 0.1.3 起支持。完整宿主包附带的 stable-3 不含此插件。先完成宿主升级和回退演练，再从现行签发者的正式插件源单独安装。

多节点共享 ASTRA_HOME 时，把连接文件放在共享状态目录之外，仅向需要使用目录的低权限节点挂载文件和 socket。审批与查询使用该节点里的同一 CLI。未挂载节点仍能使用其它命令和调度，其 plugin doctor 会显示 storage 不可用。迁移前请在具备完整授权的运行环境核对所有插件和原执行节点。

需要包含此功能的宿主、有效的官方 stable 签名索引和目录 v2。仅凭版本号、开发索引、旧授权或本地重新打包不能启用这条路径。身份、设备和普通读表插件继续使用原库。目录库不可用时，storage 查询失败，宿主不会用主库重试。

1. 单独准备 PostgreSQL 16 目录实例与专用登录。只给数据库 CONNECT、storage 模式 USAGE、storage.allowed_scope() EXECUTE 和 storage.search、storage.locations、storage.coverage 三表 SELECT，不授转授权。若授权工具同时授予 storage.policy 视图，请单独撤销。角色设置 `NOINHERIT` 和 `default_transaction_read_only=on`，不得有角色成员关系或管理权限，不能拥有数据库、模式、用户表或访问序列和底表。撤销数据库、目录模式、授权函数和投影面向 PUBLIC 的权限。启用原版三表行级安全策略，确认登录名和角色 OID 在目录中只绑定到指定 scope。
2. 在宿主运行环境设置 `ASTRA_STORAGE_READER_FILE`，值为本地私有 JSON 文件的规范绝对路径。要求普通单链接文件，不得经符号链接。Linux 下文件归宿主运行用户或 root，模式 0400 或 0600，建议放在受保护的私有目录只读挂载。Windows 隔离测试要求所有者及唯一 ACL 主体均为当前用户。不要将文件放在仓库、同步目录或可下载目录中。
3. 文件只接受字符串 `host`、`database`、`reader`、`scope`、`password` 和整数 `port`。口令由部署端单独提供，不复用主库凭据。Linux 优先将独立实例的私有 Unix socket 目录挂到宿主，`host` 写该目录的规范绝对路径，禁止组和其他用户写入。使用 TCP 时填服务器 DNS 名并额外提供字符串 `ca`，内容为专用 CA 的单张 PEM 证书，必须通过证书链和主机名校验。仅 Windows 隔离测试允许不带 CA 的 IPv4 本机回环。不能传 URL、驱动选项或自定义 SQL。
4. 在与服务一致的配置下用本机文件 owner 执行 `astra plugin install storage --dry-run`，核对正式源、包摘要、三表权限和批准标识。独立核对部署目标后，用 `astra plugin install storage --accept-plan <本次的 planDigest>` 确认。离线使用正式签名包时两步都带相同的 `--offline <签名目录>`。更换包、端点、数据库、登录、scope 或 CA 需重新批准，单独轮换口令不改变批准标识。刷新签名索引后若发现撤销或到期，目录命令不可用。旧未签包请先移除。
5. 环境变量或挂载变更后重载受影响的宿主。用 `astra plugin info storage` 核对批准状态，然后在已配对设备上用 `astra_help` 和 `astra_run` 实查。仅有批准记录无法证明数据库可用。若拒绝读取，检查文件权限、签名有效期、角色授权、范围和策略版本。需要停止访问时禁用或移除插件，管理员同时撤销数据库授权并结束存量连接。

批准标识不含口令，也不包含集群系统标识。部署端需要在接入前和恢复后独立确认实例身份、socket 挂载或专用 CA 与服务端证书。保持公钥和吊销校验，勿将未审核的同进程原生插件当作隔离代码运行。[验收与限制](归档/2027-01-02%20独立目录读取.md)列出了复核步骤。

## SDK 与独立发包

主仓维护 [SDK 1.4.0](../src/core/plugins/sdk/CHANGELOG.md)、TestKit 和模板。`npm run sdk:export` 导出 `.data/sdk`。插件仓使用经过核对的快照，构建无需检出主仓。

在插件仓运行 `npm ci --ignore-scripts`、`npm run check` 和 `npm run pack:local -- <空输出目录> bili`。需要完整开发索引时把 `bili` 换为 `--all`。开发包仅用于受控测试，公开分发使用[插件仓发行流程](https://github.com/SakuraChiyo0v0/astra-plugins#readme)，先发布依赖再发布使用方。官方已安装包不可切换到同名开发包。

## 本地开发

在自己信任的配套插件仓根目录运行 `npm ci --ignore-scripts`，再选一条路径。只用 npm 时无需安装宿主、创建账号或接入数据库。

```sh
npm run plugin:new -- hello-world
npm run dev -- hello-world
npm run test:plugin -- hello-world
npm run dev -- vrcx session
```

在同一目录也可以用本机所有者身份启动。把插件命令自己的选项放在 `--` 后面。

```sh
astra plugin new hello-world
astra plugin dev hello-world
astra plugin test hello-world
astra plugin dev vrcx --fixture session -- session --gap 1
```

`dev` 使用临时用户目录和 SDK TestKit，模拟数据放在插件的 `fixtures/`。运行结果带 `mock: true`。原生域、后台任务和库需要完整宿主，可先用 `test` 校验构建和已有测试。没有单独用例时报告仅完成契约检查。这些命令会执行本地源码，只用于可信仓库。正式试装和真实服务联调仍用独立测试实例。

## MCP 命令发现

宿主读取启用插件的公开命令。旧签名包的 `assistant` 字段仅保留格式校验，新增命令不需要声明用途或单独授权。隐藏的内部入口不会公开。

## 写一个自己的本地插件

在独立的源码目录中放两个文件。下面以主仓旁的 `greet` 目录为例，目录名可自选。这是本地开发用的示例。向插件仓接入时使用仓内 `sdk/template` 模板和 SDK 快照。

**plugin.json**

```json
{
  "schemaVersion": 1, "apiVersion": 1,
  "id": "greet", "version": "1.0.0", "kind": "native",
  "requires": { "astra": ">=0.91.0 <3", "node": ">=24" },
  "entry": "dist/index.mjs", "commands": "commands.json",
  "capabilities": [], "dependencies": {}, "hooks": []
}
```

**plugin.ts**

```ts
import { definePlugin } from '../astra-cli/src/core/plugins/sdk.ts'

export default definePlugin([{
  name: 'greet', summary: '本地问候', usage: 'astra greet', maxArgs: 0,
  async run({ principal }) {
    return { data: { greeting: 'hello ' + principal.kind } }
  },
}])
```

回到主仓根目录，沿用前面的干净环境。以下命令只编译插件，不重新构建宿主。

```powershell
node scripts/pack-plugin.mjs --source ../greet --out .data/local-plugins
$env:ASTRA_PLUGIN_INDEX = (Resolve-Path .data/local-plugins/index.json).Path
node $bin plugin install greet --dry-run
node $bin plugin install greet
node $bin greet
Remove-Item Env:ASTRA_PLUGIN_INDEX
```

命令首词必须等于插件 id。插件可以提供零段或多段子路径，使用 `definePlugin` 同步生成静态描述与处理函数映射。只允许导入本插件代码和 SDK。可通过 `ctx.fail` 返回统一业务错误，通过 `ctx.services.http.getJson` 使用带超时和取消信号的请求，HTTP 需声明 `"capabilities": ["http"]`。依赖可写为 `"dependencies": {"beatsaver": "^1.0.0"}`。缺失依赖随启用安装加入同一计划，已禁用或版本不符的依赖需要显式处理。按声明顺序解析，冲突时拒绝，不自动改变其他已锁定包的版本。

## 存储与故障处理

- 本机开发用的 `ASTRA_PLUGIN_INDEX` 必须指向可信本地索引文件的绝对路径。默认注册库是 `<ASTRA_HOME>/plugins/registry.sqlite`。可用 `ASTRA_PLUGIN_HOME` 单独设置注册库根目录，`ASTRA_PLUGIN_STORE` 指定包存储目录。不同实例不要共用一个可写注册库。
- 包由 `plugin.json`、`commands.json` 和 `dist/index.mjs` 三个普通文件组成。宿主验证索引摘要、清单、兼容性和各文件摘要。启用前在受限子进程检查导出。实际业务处理器在宿主进程执行，权限声明和摘要不能隔离恶意代码。只运行自行审查过的本地源码及包。打包阶段也会加载源码。
- 只读取命令目录时会校验文件，不执行插件入口。调用前会复核当前代并使用同一份验证过的字节执行。进程退出后无需重启服务，下一次 CLI 命令会重新读取生效代。
- `PLUGIN_STATE_CHANGED` 表示需要重新预览。若收不到提交回执，先查 `plugin list` 和 `plugin info`。遇到 `PLUGIN_REQUIRED_BY` 先处理反向依赖。`PLUGIN_INTEGRITY` 时保留现场并检查备份，避免删除注册库或覆盖摘要目录。
- 包库按 id、版本和 SHA-256 保存。相同版本禁止变更内容。修改源码后提升插件版本。当前不自动清理历史包和中断留下的未引用文件。注册库损坏时拒绝使用独立包和可替换的旧提供方，仍可运行诊断与其他领域。
- 源码模式在 `npm ci`、完整兼容构建和 `npm test` 时生成 `.data/legacy.json`。精简和试点构建只写入各自的版本目录。变更旧域的命令定义后可手工运行 `npm run catalog`。分发宿主时保留整个版本目录和 `legacy.json`。

## 备份和回退

停止写入后备份整个实例目录和数据库。保留注册库、`preview-index` 签名历史、`store`、升级收据、原入口备份以及共享节点文件。远端数据库另做一致性备份。不要恢复单独一个旧注册库来跳过撤销记录或恢复已撤销的配对。详见[发行和入口切换](release-assets.md)与[任务迁移](domain-jobs.md)。
