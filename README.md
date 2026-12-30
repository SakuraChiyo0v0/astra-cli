![Astra CLI · astra help](docs/assets/astra-cli.svg)

<p align="center"><strong>一条命令办完一件事。给你，也给你的 AI 助手。</strong></p>

<p align="center">
  <a href="https://github.com/SakuraChiyo0v0/astra-cli/releases">下载</a> ·
  <a href="docs/release-assets.md">安装</a> ·
  <a href="https://github.com/SakuraChiyo0v0/astra-plugins">插件目录</a> ·
  <a href="docs/MCP.md">接入 MCP</a> ·
  <a href="CHANGELOG.md">更新</a>
</p>

<a name="astra"></a>

# Astra CLI

Astra 把你看过的视频、收藏的仓库和本地媒体库接到同一套命令行里。你可以在终端直接查，也可以让 AI 助手通过 MCP 使用你授权的命令。

**只拿到一个 BV 号，想知道点开会看到什么？** 装好 `bili` 插件后，查一次公开信息就够了。无需登录，不下载视频。

```sh
astra bili info BV1GJ411x7h7
```

返回的 `data` 里有这三个字段。

```json
{
  "title": "【官方 MV】Never Gonna Give You Up - Rick Astley",
  "duration": "3:33",
  "pages": 1
}
```

## 从哪里开始

**[Astra CLI 2.6.2](https://github.com/SakuraChiyo0v0/astra-cli/releases/tag/v2.6.2)** 支持在升级时保留中断的音乐订阅任务。`lib scan` 每轮照常检查变化，未变文件的 `last_seen` 至少间隔 6 小时才刷新。查看最近一次巡检时间请以 `scan` 事件为准。

个人设备仍可按需设为 MCP 所有者。升级后原有授权保持不变。

| 我想做什么 | 从这里开始 |
| --- | --- |
| 自己在本机用 | `astra plugin trust` 查看当前模式。看过[官方来源的信任范围](docs/plugins.md#个人使用)后，可选 `astra plugin trust official` |
| 自己的设备使用全部命令 | [开启所有者权限](docs/MCP.md#个人设备全开)。已有服务运行 `astra plugin access laptop owner --dry-run`，新设备运行 `astra mcp pair laptop owner --dry-run` |
| 只共享某一项查询 | [配对一台设备](docs/MCP.md#首次配对)。例如只共享已批准的游玩摘要，运行 `astra mcp pair laptop personal --only vrcx.session` |
| 查助手为什么看不到某条命令 | `astra plugin access desktop --only vrcx.session`。把 `desktop` 换成助手的服务名，参考[按用途授权](docs/MCP.md#按用途授权) |
| 写一个插件，马上试一试 | 在[插件源码仓](https://github.com/SakuraChiyo0v0/astra-plugins)安装依赖后执行 `npm run dev -- vrcx session`。使用模拟记录，不连接个人数据库 |
| 让新插件可供助手调用 | 所有者设备在插件启用后即可使用。要给其他设备单独共享查询，可在插件仓运行 `npm run plugin:new -- fieldnote --assistant public`，[在清单声明用途](docs/plugins.md#由插件声明助手用途) |

需要 **Node.js 24 或更高版本**。从[发行页](https://github.com/SakuraChiyo0v0/astra-cli/releases)下载发行文件，按[安装指南](docs/release-assets.md)核验签名、预览并确认安装。程序目录和存放账号、数据的状态目录要分开。

| 你的环境 | 选哪个包 |
| --- | --- |
| 电脑上只用几项功能 | 精简包。先装核心，再在线选插件 |
| NAS 或离线机器 | 完整包。内含签名索引和插件包，新装时加 `--preset full` 可一次装齐 |
| 从已有的 2.x 安装升级 | 使用目标版本的完整包，保留原安装收据、程序目录和状态目录。参见[升级与回退](docs/release-assets.md) |
| 从官方 0.93.0 迁移 | 先备份并停止写入，按[迁移步骤](docs/release-assets.md)使用完整包。保留原执行器，供旧任务恢复 |

### 试跑第一条查询

下面沿用安装指南里的 `$entry` 和 `ASTRA_HOME`。在同一个终端里，先确认正在使用的新入口，再预览安装。已经装过 `bili` 的实例可以直接跳到查询。

```sh
node "$entry" version
node "$entry" plugin install bili --dry-run
```

预览会列出 `bili` 和它依赖的 `bili-media`。核对来源、权限与新增命令。确认后，将 `PLAN_DIGEST` 换成本次返回的 `data.planDigest`。离线安装时，两次安装命令都加上 `--offline "$offline"`。

```sh
node "$entry" plugin install bili --accept-plan PLAN_DIGEST
node "$entry" plugin doctor bili
node "$entry" bili info BV1GJ411x7h7
```

当 `data.healthy` 为 `true`，且最后一条命令返回视频标题时，安装和访问都通了。本文用 `astra` 简写 `node "$entry"`。如果机器上还有旧版，继续用绝对路径调用。

## 从一次查询到日常使用

| 想做的事 | 可以这样查 |
| --- | --- |
| 只记得看过的视频标题里有「摄影」 | `astra bili history search 摄影 --limit 5` |
| 找出 Star 过的自托管项目 | `astra github library 自托管 --limit 5` |
| 看本地视频的编码、分辨率和时长 | `astra media info ./sample.mp4` |
| 看批量任务跑到哪了 | `astra jobs` |

前两条查的是已经归档的历史和已同步的 Star 快照。首次使用请先看 `astra help bili history` 和 [GitHub 收藏指南](docs/github.md)。本地媒体分析需要可用的 `ffprobe`。

<details>
<summary><strong>更多命令示例</strong> · 邮箱、音乐、视频、阅读与游戏</summary>

以下命令需要对应插件。个人数据查询还需要自己的账号或已同步数据。用 `astra help` 加命令名查看参数和前置条件。

### 邮箱

`astra mail list --limit 5` 查看最近的邮件。IMAP 以只读方式打开邮箱，不把邮件标记为已读。

### 音乐

`astra music search 海阔天空` 搜索歌曲。遇到原唱、翻唱或 Live 版本难以区分时，检查返回的 `candidates`，再用选中的 `ref` 继续。

### B 站

`astra bili popular --limit 10` 看热门列表。`astra bili info BV1GJ411x7h7 --probe` 还会查询当前会话实际可用的画质。

### 媒体处理

`astra help media cut` 查看如何按起点和时长裁剪。`astra help media thumbnail` 查看如何按时间点截取封面。

### 漫画

`astra comic search 葬送的芙莉莲` 搜索作品，按返回的来源和分组选择版本。

### JM 本子

`astra help jm subscribe` 查看连载订阅和更新检查方式。

### Steam

`astra steam wishlist` 查看愿望单和折扣，`astra steam library` 查看游戏库。

### BeatSaver

`astra beatsaver info 14ec2` 查询公开地图的曲名、时长和页面链接。

### Epic

`astra epic library` 查看游戏库，`astra epic free` 查看限免游戏。

### 闲鱼

`astra xianyu items` 查看商品列表，`astra xianyu monthly` 查看月度统计。

</details>

## 让 AI 助手来查

平时直接运行 CLI，无需常驻进程。需要远程调用时，启动独立的 MCP 服务，按[接入指南](docs/MCP.md)配置 HTTPS、服务身份和命令权限。客户端只需认识两个工具。

| 工具 | 示例输入 |
| --- | --- |
| `astra_help` 发现可用命令 | `{"query":"bili history search"}` |
| `astra_run` 执行查询 | `{"command":"bili history search","args":["摄影","--limit","5"]}` |

只读接入时，在安装或更新插件时加 `--service-read allow` 批准查询。服务端名单启用 `@paired` 后，本机用 `mcp pair` 选择命令并为每台设备生成独立令牌。以后用 `plugin access` 调整权限，断开设备用 `mcp pair <设备名> off`。本机所有者令牌留在本机。

### 输出约定

默认模式下，标准输出只有一个 JSON，进度写入标准错误。脚本可以按下面的顺序处理结果。

- **成功** · 读取 `data`，留意可选的 `warnings`。
- **已转入后台** · 当 `data.status` 为 `job_started`，记下 `data.job.id`，用 `astra job` 加任务 ID 跟踪进度。
- **失败** · 读取 `error.code` 和 `error.message`。有 `hint` 时按提示处理，`retryable` 为真时再考虑重试。

## 宿主与插件怎么配合

SDK 1.4 支持[逐表审批数据库读取权限](docs/plugins.md)。在连接 Sakura 同步库的实例中，用 `astra plugin install vrcx --dry-run` 核对安装计划，审批后通过 `astra vrcx session` 查询最近一段游玩。独立插件 [vrcx](https://github.com/SakuraChiyo0v0/astra-plugins/blob/main/docs/vrcx.md) 无需安装 `vr`。

SDK 1.3 支持[跨插件调用与独立状态](docs/plugins.md)。[音乐收藏同步](https://github.com/SakuraChiyo0v0/astra-plugins/blob/main/docs/bili-music-sync.md)可从正式源单独安装。

Astra 2.6.2 完整包附带的离线插件集（`stable-3`）提供 **340 条业务命令**。在线更新后，用 `astra help` 查看当前实例的命令。帮助页从插件清单生成，执行时只加载目标插件和它的依赖。

| 组件 | 负责什么 |
| --- | --- |
| [宿主](src/core/) | 统一处理身份、配置、数据库、资产、审计和通知 |
| [插件运行时](src/core/plugins/) | 验证包与依赖，注册命令，按需注入 SDK 服务 |
| [业务插件](https://github.com/SakuraChiyo0v0/astra-plugins) | 实现平台接口、内容匹配和单项任务处理 |
| [任务与调度](docs/domain-jobs.md) | 后台任务绑定创建时的版本。定时器调用 `astra schedule tick`，由宿主检查到期计划 |

原生插件与宿主共享 Node.js 进程权限。只安装可信来源的包。签名用于核对来源和内容，无法隔离代码执行。

### 数据目录

默认状态目录为 `~/.astra`，可用 `ASTRA_HOME` 指定。配置、插件、账号会话和默认 SQLite 数据库都跟随实例。也可使用 PostgreSQL，单独安排数据库备份。请妥善保管状态目录及备份。

<details>
<summary><strong>开发 Astra CLI</strong> · 构建、测试和源码入口</summary>

## 开发

在主仓根目录执行。媒体相关测试还需要 FFmpeg。开发构建放在独立目录中，已部署实例请使用签名发行包升级。

```sh
npm ci --ignore-scripts
npm run build:core
node .data/build/core/astra.mjs version
npm run check
```

### 目录

[命令入口](src/main.ts) · [MCP 服务](src/mcp.ts) · [身份认证](src/auth/) · [调度](src/schedule/) · [SDK 与测试工具](src/core/plugins/sdk/) · [兼容性回归](docs/compat-tests.md)

### 设计取向

按用户想完成的事设计命令。无法确定内容版本时返回候选，音质和画质以实际结果为准，耗时工作交给后台任务。

### 开发新能力

新增平台优先从[插件脚手架](https://github.com/SakuraChiyo0v0/astra-plugins#从零创建一个插件)开始。接入本地外部工具前，先看[适配边界](docs/external.md)。

在配套插件仓的根目录可以直接运行 `npm run plugin:new -- hello-world`、`npm run dev -- hello-world`、`npm run test:plugin -- hello-world`。使用本机 owner 的 CLI 入口见[本地开发](docs/plugins.md#本地开发)。

</details>
