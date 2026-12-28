# Astra 插件指南

P3 开发版使用[独立插件仓](https://github.com/SakuraChiyo0v0/astra-plugins)的签名预览源。BeatSaver 1.1.0 和 1.2.0 已分别发布。宿主沿用 0.93.0 开发版本号，正式版同号入口尚无这组管理命令。通过 `help plugin` 检查入口，避免误用 PATH 中的另一个 astra。

## 先选宿主

| 构建命令 | 入口 | 全新实例的公开命令 | 用途 |
|---|---|---:|---|
| `npm run build` | `dist/astra.mjs` | 415 | 兼容现有 405 条命令，加 10 条本地管理命令 |
| `npm run build:pilot` | `.data/build/pilot/astra.mjs` | 412 | 保留其他旧域，物理排除内置 BeatSaver |
| `npm run build:core` | `.data/build/core/astra.mjs` | 75 | 独立核心、auth、schedule 和插件管理。配置仅保留 3 个代理键与 5 个通知键 |

全新核心可直接体验按需安装。兼容档案保留旧实现，`plugin list` 只列独立安装的包。安装、更新和搜索默认联网读取签名索引。日常运行、帮助、禁用、回退和卸载无需连接分发服务。BeatSaver 的地图查询仍需访问公开 API。

## 隔离试用

需要 Node.js 24 或更高版本、支持硬链接且可写的普通本机磁盘。以下 PowerShell 示例在仓库根、一个新开的终端运行。所有环境改动仅在这个终端内生效。不要把测试目录指向正式实例。

```powershell
# 先清掉调用环境中的 Astra 覆盖项，避免沿用已有数据库地址或令牌
Get-ChildItem Env: | Where-Object { $_.Name -like 'ASTRA_*' } | ForEach-Object {
  [Environment]::SetEnvironmentVariable($_.Name, $null, 'Process')
}
$env:ASTRA_HOME = Join-Path ([IO.Path]::GetTempPath()) ('astra-trial-' + [guid]::NewGuid())
npm ci
npm run build:core
$bin = (Resolve-Path .data/build/core/astra.mjs).Path
node $bin auth owner-token
node $bin plugin list
node $bin plugin search beatsaver
node $bin plugin install beatsaver@1.1.0 --dry-run
node $bin plugin install beatsaver@1.1.0
node $bin help beatsaver
node $bin beatsaver latest --limit 1
node $bin beatsaver info 14ec2
node $bin beatsaver search "taylor swift" -n 1
node $bin plugin disable beatsaver
node $bin plugin list
node $bin plugin enable beatsaver
node $bin plugin update beatsaver@1.2.0
node $bin beatsaver info 14ec2
node $bin plugin info beatsaver
node $bin plugin rollback beatsaver --to 1.1.0
node $bin beatsaver info 14ec2
node $bin plugin doctor
node $bin plugin remove beatsaver
node $bin plugin list
```

只需首次运行 `auth owner-token`。它会在新实例中写入本地凭据。不要把实例目录加入代码仓库或打包分享。使用独立体验 ZIP 时按包内 README 操作，始终运行顶层的 `node astra.mjs`，实例数据在同目录的 `.trial` 中。

不指定版本的 `plugin install beatsaver` 和 `plugin update beatsaver` 选择最新兼容版。`plugin install --preset maps` 补齐地图预设的缺项。指定版本能复现上面的对照实验。地图 `14ec2` 在两版均返回 293 秒，1.2.0 的 `data.url` 可直接打开地图页面。回退到 1.1.0 后该字段消失。

## 签名源、离线导入与备份

客户端匿名读取 [preview 分支的累计索引](https://raw.githubusercontent.com/SakuraChiyo0v0/astra-plugins/refs/heads/preview/registry/index.json)，从对应的 [GitHub 预发布](https://github.com/SakuraChiyo0v0/astra-plugins/releases) 下载归档。主分支可以提前包含候选索引，客户端只跟随 `preview`。宿主内置 Ed25519 公钥，校验范围包括签名原文、仓库、频道、时间、序号、归档来源、长度、摘要、命令描述、依赖、授权以及适用平台和运行时。只接受已登记的 HTTPS 下载域。当前试点包为原生 ESM，签名不能替代代码审阅。

离线时把最新有效的 `index.json` 和所需历史版本的 `.tar.gz` 放在同一目录。不要手动解包或改名。`--offline` 需要本机绝对路径，每次独立指定。可在另一个空实例中验证。

```powershell
$media = (Resolve-Path -LiteralPath ./Astra-P3-Offline).Path
node $bin plugin search beatsaver --offline $media
node $bin plugin install beatsaver@1.1.0 --offline $media
node $bin plugin update beatsaver --offline $media
node $bin plugin doctor
node $bin plugin rollback beatsaver --to 1.1.0
```

- `plugin search` 和实际安装或更新会保存已验证的索引快照。见过新序号就拒绝较旧索引、同序号分叉或改写已知条目。`--dry-run` 在内存中核对同一套规则，不保存快照。即使包下载失败，新获知的撤销仍会生效。日常启动不会自动刷新撤销，离线机器只知道本机已验证的记录。
- `PLUGIN_SIGNATURE`、`PLUGIN_INDEX_REPLAY`、`PLUGIN_INDEX_EXPIRED` 分别表示签名不被信任、索引回放和时间无效。核对时钟并获取最新签名索引。过期时已锁定且未撤销的包仍可执行。`PLUGIN_REVOKED` 会阻止执行、安装、启用和回退到对应包，可更新到修复版或回退至可用历史版本。
- 备份和恢复前停止所有写入，整体复制 `<ASTRA_HOME>/plugins`，包含 `registry.sqlite`、`preview-index` 和 `store`。自定义目录时分别保留完整注册库和包库。在独立实例初始化身份，恢复后先执行 `plugin doctor`，核对 `healthy`、版本、摘要和开关。旧备份可能缺少近期撤销，重新联网后先执行 `plugin search`。
- P2 的 `ASTRA_PLUGIN_INDEX` 仅用于显式指定受信任的本机开发索引，设置时替代默认联网源。`--offline` 总是使用签名索引。切换到官方预览源前清除该变量，在已有本地包上运行 `plugin update beatsaver --dry-run` 并核准来源变化。锁定签名来源后禁止直接降到未签名更新、混合依赖或跨来源回退。

## 重复验证

以下脚本只用 Node 标准库。每次新建临时实例，初始化独立身份，核对精简宿主文件摘要、命令数量和版本，最后清理临时状态。在线模式还会核对真实地图详情。离线模式使用同一组公开归档并拒绝联网请求。需要可用的签名索引以及两个未撤销的版本。

```powershell
node scripts/verify-preview.mjs --host .data/build/core --online
node scripts/verify-preview.mjs --host .data/build/core --offline ./Astra-P3-Offline
```

传入解压后的体验包时，`--host` 指向其中的 `host` 子目录。该脚本输出单个 JSON，成功时 `data.states` 中依次为 1.1.0、1.2.0、1.1.0。详细验证和范围见 [P3 实施记录](归档/2026-12-28%20Astra%20插件化%20P3.md)。

## 十个本机管理入口

所有管理入口和原生独立包命令都只接受文件来源的本机 owner 身份。即使获得远端通配授权，也不能经 MCP 发现或执行这些管理动作。

| `plugin` 子命令 | 说明 |
|---|---|
| `list` | 读取当前生效代、版本、开关、实际可执行状态、阻塞原因和已退役的旧提供方 |
| `info <id>` | 查看包摘要、入口、命令、声明的权限、依赖和反向依赖 |
| `search [关键词]` | 查看索引来源、版本、运行时兼容性、撤销与预设。缺少兼容性声明的开发包显示 null，安装时重验包清单 |
| `doctor [id]` | 复验本地注册库、文件摘要、兼容性和依赖。用 `healthy` 判断检查结果。注册库不可读时返回错误 |
| `install <id>[@版本]` | 选定精确版本或最高兼容稳定版并默认启用。`--disabled` 只安装。`--preset maps` 安装缺少的预设项 |
| `disable <id>` | 隐藏命令并拒绝新调用，保留历史包和设置。有启用中的依赖方时拒绝 |
| `enable <id>` | 再检查包、入口和依赖。需要的依赖未启用时先处理依赖 |
| `update <id>[@版本]` | 升级一个已安装插件，保留原开关。禁止用 update 降级 |
| `rollback <id> --to <版本>` | 从本机已安装历史恢复仍在库中的版本，重验文件和权限。可断开索引使用 |
| `remove <id>` | 从当前清单移除，保留历史文件、数据和设置。已替换的旧实现继续保持退役 |

六个变更命令均接受 `--dry-run` 和 `--accept-plan <摘要>`。预览仅检查归档与元数据，不运行入口、写入包目录或发布新代。检查 `packages`、`needsApproval`、`addedCommands`、`removedCommands` 和 `planDigest`。目录变动、活跃代变化、索引或所选产物变化会使旧确认失效。同状态重复操作不增加代数。

### 显式替换兼容档案中的 BeatSaver

在另一个全新隔离实例中使用 `npm run build` 的产物并初始化本机身份。首次替换使用下面的两步，先检查打印出的计划，确认后再运行最后一行。只允许已在旧域清单声明可替换的领域切换提供方。

```powershell
$bin = (Resolve-Path dist/astra.mjs).Path
$plan = node $bin plugin install beatsaver --replace-legacy --dry-run | ConvertFrom-Json
$plan.data | ConvertTo-Json -Depth 8
# 确认提供方、摘要、权限及影响后再执行
node $bin plugin install beatsaver --replace-legacy --accept-plan $plan.data.planDigest
```

旧版和新版展示相同的三条命令时，新增与隐藏清单均为空，`needsApproval` 仍会提示替换。禁用、损坏和卸载都不会自动启用旧实现。需要继续使用时可在同一实例重装历史上相同摘要的可信包。切换前应使用独立测试实例，避免影响依靠旧提供方的远端调用。

## Bilibili 本地试点

使用 P4 的精简构建和插件仓的本地包。当前签名源只发布过 BeatSaver。`bili` 需要 SDK 1.1 的宿主服务，0.93.0 正式版和 P3 预览宿主均不能直接运行。先在独立的无凭据环境执行，避免沿用正式数据库、工作目录或通知出口。打包好的 P4 体验包已设置本地索引和隔离目录，按包内 README 使用即可。

两仓同级检出时，从主仓根目录运行以下 PowerShell。首次使用先分别在主仓和插件仓安装锁定依赖。`pack:local` 要求输出目录不存在。

```powershell
npm run build:core
$bin = (Resolve-Path .data/build/core/astra.mjs).Path
$trial = Join-Path ([IO.Path]::GetTempPath()) ("astra-p4-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $trial | Out-Null
npm --prefix ../astra-plugins run pack:local -- (Join-Path $trial packages) bili
Get-ChildItem Env: | Where-Object Name -like 'ASTRA_*' | Remove-Item
$env:ASTRA_HOME = Join-Path $trial home
$env:ASTRA_PLUGIN_INDEX = Join-Path $trial packages/index.json
node $bin auth owner-token
$plan = node $bin plugin install bili --dry-run | ConvertFrom-Json
$plan.data | ConvertTo-Json -Depth 8
```

在空实例中应看到两个包、44 条新增命令、服务授权列表为空，以及凭据、媒体、任务等能力提示。核对来源和两个 SHA-256 后，单独确认这一份计划。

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
| 切换兼容宿主 | 有内置 B 站时，在预览和确认命令中均加 `--replace-legacy`。旧任务先由原实现处理。接管整个 `bili` 后，禁用、卸载或故障均不回落到旧实现 |
| 移除与重装 | 先用 `plugin remove bili --dry-run` 检查任务，再移除主包和未被依赖的库。保留业务数据、会话与历史版本，同版本只可重装相同摘要 |

服务读取默认关闭。确需共享时，本机 owner 在 `plugin install bili --service-read allow --dry-run` 核对范围，用相同参数把 `--dry-run` 换为 `--accept-plan <摘要>`。仍须给服务主体逐项授予 `bili.info`、`bili.search`、`bili.history.stats` 或 `bili.history.search`。后两项会读取当前 B 站账号的个人历史。公开查询不带登录会话。`mcp.cli` 和 `bili.*` 均不代替精确授权。用 `--service-read deny` 撤销插件共享。主包或依赖发生版本变更后需重新审批，回退不会恢复之前的批准。

`backup` 的 P4 回执记录插件代、包摘要、配置与文件摘要。SQLite 的 `backup restore` 只在同一实例、收据和业务表结构匹配时恢复业务表，保留恢复前副本和当前的授权、插件、会话、任务、订阅、调度及审计记录。不要在任务执行中恢复。PostgreSQL 的业务库需由数据库工具另行备份与恢复。更多验证及回退限制见 [P4 实施记录](归档/2026-12-28%20Astra%20插件化%20P4.md)。

## SDK 与独立发包

主仓维护 [SDK 1.1.0](../src/core/plugins/sdk/CHANGELOG.md)、TestKit 和模板。`npm run sdk:export` 生成 `.data/sdk`，含 `services.ts` 在内的七个文件和 `SHA256.json`。插件仓使用经复核的版本化快照，独立安装依赖和执行测试，不需要相邻的宿主检出。升级 SDK 时先校验协议、版本和逐文件摘要。

在插件仓单独执行 `npm ci --ignore-scripts`、`npm run check`、`npm run build -- beatsaver` 和 `npm run verify`。后者需要构建结果与当前签名索引相同。签名、标签、撤销与轮换流程见[发布指南](https://github.com/SakuraChiyo0v0/astra-plugins/blob/main/docs/release.md)。业务迭代在插件仓进行，主仓旧版 BeatSaver 仅用于兼容和本机开发演练。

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
