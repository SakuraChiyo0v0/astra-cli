## 2.8.5

- 支持从正式 2.8.4 升级。原有插件、读表授权和任务仍按原升级规则逐项核验，升级不会自动安装 storage。
- storage 0.1.3 起需要 2.8.5 或更高的 2.x 宿主。仅接受现行公钥签发的 stable 包，经本机所有者批准后只读独立目录库的三张投影。配置、签名或数据库权限异常时拒绝查询，主库不接管目录请求。详见[配置与授权](docs/plugins.md#为-storage-绑定独立的只读目录库)和[回退条件](docs/release-assets.md)。

## 2.8.4

2.8.2 与 2.8.3 为未发布的候选版本。

- 插件索引改用独立的 NAS 签发密钥，按通道和序号区分新旧公钥。旧签名不能发布新批次，新密钥不能重写历史批次。
- 支持从 2.8.1 升级。同一合集跨版本再次整批失败时，逐条核对历史收据、任务和订阅指针并原样保留。请先更新宿主，再获取 stable-15 或更高版本。详见[升级和回退说明](docs/release-assets.md)。

## 2.8.1

- 支持从 2.8.0 升级和回退。新增 `--retain-failed-bili`，可与历史音乐任务一起保留一条经核验的 B 站合集订阅失败记录。保留原任务绑定和失败状态，不自动下载。

## 2.8.0

- 从 2.8.0 起，CLI 发行签名改用独立的 NAS 公钥。首次升级请通过独立可信渠道核对公钥指纹 `737ae75bf435a3e8c60bb59145b5b5bfbdc39ed3e242e7268bbce09015b367ed`，再用新版源码验签。旧密钥未交叉签署本次迁移，插件签发者不变。

- 百度网盘任务支持分批转存、按需下载、去重、进度查询、续跑和文件清单。需要配套的 panbatch 适配器。
- MCP 可用 `*` 分页列出所有公开命令。支持从正式 2.7.2 升级和回退。

## 2.7.2

- MCP 支持中文短句发现命令。询问 VRChat 世界收藏总数时，优先找到 `vr favorites`。VR 2.4.0 支持 `--count` 返回去重数量，自动分页的插件不再收到单页警告，旧版仍保留范围提示。
- 支持从正式 2.7.1 升级和回退。完整包仍附带 stable-3，统计功能需单独升级 VR 插件。

## 2.7.1

- 升级器可在逐项核对原始调度快照后，保留已删除的一条未绑定调度及单独停用的其他调度。不会启用调度、改动任务或重写原始收据。预览、回退和恢复使用同一份证明。
- 支持从正式 2.7.0 升级，核对已配对设备、插件和旧任务使用的原版本。

## 2.7.0

- **不兼容变更**。Astra 现在只供个人使用。移除角色、命令授权、设备用途分级、插件共享审批和 MCP 参数清单。旧 Bot、用户和未配对服务不能调用。历史记录保留。
- 本机运行 `astra mcp devices` 核对设备，用 `astra mcp pair <设备名> --reuse <令牌编号> --yes` 沿用有效的个人令牌。新设备用 `astra mcp pair <设备名> --yes`，断开用 `astra mcp unpair <设备名> --yes`。配对和断开不加 `--yes` 只预览。
- 已配对设备可以用本机所有者的全部公开业务和管理命令，包括新增插件、写入和删除。隐藏入口和服务启动命令除外。命令确认、签名校验、表读取批准和任务执行节点检查仍然生效。见[迁移说明](docs/MCP.md#从旧版迁移)。
- 支持从正式 2.6.2 升级和回退。跨版本保留中断的音乐订阅时，逐次核对历史收据、原始入口和任务摘要，保留原执行版本和队列。

## 2.6.2

- 升级时可显式保留一条中断的音乐订阅任务。升级器核对原订阅、执行身份、插件、退出的工作进程和全部待处理项。任务保持中断，不会启动下载或改写进度。
- 支持从正式 2.6.1 升级，保留原有 MCP 设备权限。

## 2.6.1

- `lib scan` 仍逐轮巡检、记录事件。处于正常状态且身份、大小、修改时间和已有指纹均满足复用条件的文件，`last_seen` 至少间隔 6 小时才刷新。变更、移动、丢失和恢复仍在当轮处理。并行扫描通过原时间戳核对避免重复刷新。
- 修复同路径、同大小和修改时间的替换文件可能复用旧指纹的问题。设备号或文件编号变化时重新核对。
- 支持从签名版 2.6.0 升级和回退。任务来自更早版本时，逐版核验切换收据、原入口、程序树和完整任务摘要。保留现有插件和设备权限，不会自动授予所有者权限。

## 2.6.0

- 个人设备可以一次开启 MCP 所有者权限。已有服务用 `plugin access <服务名> owner`，新设备用 `mcp pair <设备名> owner`。已启用和以后新增的业务、管理命令自动可见，无需逐条授权。
- `auth whoami` 会显示调用设备和实际使用的所有者身份。设备令牌、服务名单和命令自身的确认继续生效。通过 MCP owner 签发新令牌时只返回本机交付文件路径。
- 升级不会自动扩大权限。支持从正式版 2.5.0 升级和回退。已完成任务跨过多次升级时，逐次核验收据、原入口和程序目录。

## 2.5.0

- 插件 SDK 1.5 增加按整数游标翻页及按时段查重叠记录的能力，保留现有表授权与每页上限。

## 2.4.0

- 本机所有者可选信任官方正式源，兼容更新沿用已批准的只读查询。可以按用途管理服务角色，单独诊断一条命令的可见性。
- 在可信的插件源码仓直接创建、模拟运行和测试插件。
- 新增 `mcp pair`。本机一次确认完成设备账号、用途角色与限期令牌的创建。服务端可选 `@paired`，无需每加一台设备就改名单。撤销只影响对应设备的配对令牌与用途绑定。
- 普通插件可在 `plugin.json` 的 `assistant` 中列出公开查询、个人查询和可委托执行的命令。按来源、用途和具体命令检查，换用途后旧授权失效。新增此类命令无需修改宿主。
- 单独批准后，助手可查询最近一次 VRChat 游玩时长摘要。账号、好友、访问明细和通用表查询仍留在本机。
- 完整安装升级时按签名历史核对后装的正式插件，保留旧入口、插件和身份数据。从 2.3.x 升级时，可核验并原样保留已完成且无可重试子项的插件任务。

## 2.3.1

- 修复已新增音乐收藏同步调度的实例无法升级的问题。使用 `--updated-plugins --retain-music-schedule` 核对并保留这一条本机 owner 调度，原有调度和绑定仍逐项受收据保护。升级不会创建任务或扩大权限。

## 2.3.0

- SDK 1.4 允许独立命令插件在 `plugin.json` 逐表申请 PostgreSQL 只读权限。宿主显示安装计划，绑定包摘要保存审批，禁用或移除后撤销。仅限本机文件身份的所有者使用。
- 使用 `astra plugin install vrcx --dry-run` 预览并审批独立的 Sakura 历史查询插件。通过 `astra vrcx session`、`visits`、`friend`、`freshness` 查询记录。`vr` 2.0 移除原来的四个入口。详见[插件指南](docs/plugins.md)。

## 2.2.1

- 已从官方稳定通道更新插件的 2.0.0、2.1.0 和 2.2.0 完整安装可用 `--updated-plugins` 原地升级。升级器从原始收据核对历代注册记录、签名索引和当前插件，保留已安装版本、授权、任务和调度。
- 预览和确认绑定同一份插件状态，回退和恢复也会复核。详见[升级说明](docs/release-assets.md)。

## 2.2.0

- SDK 1.3 增加直接依赖的命令调用和独立 JSON 状态。安装预览列出调用范围，普通提供方用 exposes 选择要开放的命令。
- 增加音乐收藏同步的三项 MCP 只读候选权限。仍需单独批准包和服务账号，调度以及人工确认只允许本机文件 owner。

## 2.1.0

- MCP 新增可信模式。服务账号须同时具有 `mcp.cli`、`mcp.trusted` 和具体命令权限，才可调用正式插件的前台业务和写入选项。已有账号不会自动获得可信权限。
- 普通 Bot 可通过 `bot.read` 使用经过批准的部分公开查询。远程身份管理须额外授予可信服务 `mcp.identity-admin` 和具体命令。服务目录诊断新增可信授权预览。
- 新增从官方 2.0.0 原地升级和回退的路径，沿用已核验的插件和状态。升级前请阅读[发行说明](docs/release-assets.md)。

## 2.0.0

- 主程序默认只提供 77 条核心命令。27 个业务插件和 1 个共享库独立安装，完整预设保留 0.93.0 的 405 条公开命令，新增 10 条插件管理与 2 条历史任务管理命令。
- 支持官方在线签名源、完整离线包、按需安装、开关、依赖校验、更新、回退和诊断。帮助从静态清单生成，日常调用无需访问插件分发服务。
- 使用 SDK 1.2.0。Bilibili 的凭据代理、共享存储、任务、订阅和画质库按版本绑定，调度与 MCP 会重新核验提供方及权限。共享卷支持指定唯一执行节点。
- 旧实例请按[迁移指南](docs/release-assets.md)升级。原版执行器留给已有任务，默认不恢复、不重发身份。服务侧只读访问需单独批准和精确授权。原有通配业务权限不会自动继承。
- `bili-ext` 是可选的本机只读适配器，需单独核验环境并明确启用。详见[外部工具](docs/external.md)。

## 0.93.0

- 新增 `github library lists` 和 `github library organize`，查看 GitHub 收藏列表，按仓库名、简介和主题生成待审核的分类建议。
- 默认只预览。仅本机 owner 可通过 gh 显式执行方案，创建缺少的公开列表并补充归属。保留原列表和 Star，跳过暂缓、私有和已归档仓库。
- 公开模式和 MCP 设备不开放收藏管理。升级不启用定时通知。

## 0.92.0

- GitHub 巡检新增 `--all` 分页检查账号拥有的仓库，支持 `--table` 按优先级查看健康报告。
- 核对默认分支最新提交和活动工作流，区分历史运行、未运行、发布与部署等任务。细分 Dependabot 告警关闭、归档与权限不足。
- 保留原有通知范围，仅报告覆盖缺口时不推送。升级不会自动启用调度。

## 0.91.0

- 新增 GitHub 公开数据与 gh 只读接入，支持收藏检索、发现、订阅、巡检和 MCP 受限查询。调度可直接以停用状态创建。
- 合并 NAS 已运行的 0.81 至 0.90.2 功能，保留主线设备授权检查。

## 0.90.2

- Kura 映射使用 WebSocket 传输经证书验证的 Astra MCP TLS 会话。

## 0.90.1

- MCP 可分别授权多台设备，支持按服务账号显式授权个人历史统计与查询。

## 0.90.0

- 新增个人 B 站历史增量归档、重看去重、检索与同步统计。保留原有在线查询。

## 0.89.0

- MCP 新增可选的 CLI 模式，按已授予的命令权限提供完整参数、标准输入和命令说明。受限模式保留原有清单。
- 新增 douyin folders 查询自建收藏夹。修复四段命令误路由，以及无参数 weather 被当成命令组的问题。
- 增加 MCP 与 CLI 的注册表一致性测试和只读授权差异检查脚本。

## 0.88.0

- db snapshot 在 NAS 上按日生成 PostgreSQL 压缩快照，核对归档与每表内容清单，日、月共享版本。

## 0.87.1

- 视频巡检改为首帧检查，MP4 另核对容器边界。轻检结果单列 light，跳过视频整文件哈希与全片解码。

## 0.87.0

- 新增 lib deep-check，在 Linux 上按系统负载分批检查已登记文件。完整解码音视频，按资产位置、文件身份和摘要缓存结果，支持 --status 查询。原文件只读。

## 0.86.5

- 音乐入库区分音频流与落盘文件摘要，避免带封面或标签的音乐在完整性核验时误报。

## 0.86.4

- 巡检写回前比对根目录、路径、状态与归属，避免与修复或逻辑删除并行时覆盖新状态。

## 0.86.3

- 巡检单列空文件和疑似截断图片，不收录、不覆盖旧指纹。校验跳过目录，区分读取错误和内容变更。
- Pixiv 使用同目录临时文件发布，避免写入中断时留下空的正式文件。

## 0.86.2

- 巡检和认领共享媒体格式列表。未登记的不支持格式按扩展名单列，已登记文件仍按原路径核对。
- 已归档的根目录保留历史关联，不参与巡检和自动发现。升级时执行 astra db migrate。

## 0.86.1

- 扫描、自动认领和手动认领跳过转码中的 .out-<PID>.tmp.<格式> 文件。已替换版本和误收的临时记录单独保留、统计，不自动补回。

## 0.86.0

- 逻辑删除保留位置和历史，单独统计回收、关联和待恢复记录。下载前核对已有资产，无法判定的缺失暂停补回。新增本机 lib policy。

## 0.85.4

- lib where 遇到未挂载的根目录时标记 root_unavailable，只返回数据库状态，避免跨容器误报缺失。

## 0.85.3

- lib where 可根据已确认的内容关联查找现存文件，核对归属、可见范围和完整 SHA-256，保留旧位置及历史。

## 0.85.2

- 修复旧文件编号复用导致的错误认领。离线记录不能仅凭 inode 恢复，在原路径存在时不按目录内改名处理。

## 0.85.1

- 资产巡检在根目录不可用或遍历不完整时保留原状态并报告。登记为章节目录的漫画不会因按文件遍历而误报丢失。

## 0.85.0

- 修正战绩汇总 SQL、虎扑检索连接释放、B 站 DASH 选流、短篇正文识别、小说推荐误命中和谱面多词检索。X 用户查询遵守暂停设置。MCP 支持漫画分组及统计过滤。

## 0.84.2

- 原曲 ID 返回仅含主唱署名的 FLAC 时，需至少两个其他平台同版佐证、完整标签与时长复核及 PCM 校验。入库沿用原专辑完整署名。

## 0.84.1

- music get 保留搜索词边界，防止将歌名和歌手拼接成其他歌手的作品名。

## 0.84.0

- music get 支持歌手与歌名双向精确匹配，普通搜索漏歌时从歌手曲目目录补查。版本冲突时保留候选。
- FLAC 遇到解码异常时，先校验完整 PCM 和末帧 CRC，再清理可确认的尾部杂数据并严格复验。无法确认时拒绝该文件。

## 0.83.0

- 音乐下载同档先换源，下载失败、片段或版本错误在写标签前排除该音源与平台组合，继续尝试。磁盘错误、用户取消和入库失败不会触发重复写入。
- music source test 支持 --auto 与 --source，保留逐平台结果。加载脚本时校验导入时的 SHA-256。

## 0.82.0

- 洛雪增加 QQ、酷狗、咪咕、汽水同曲检索，严格核对版本与下载后的音频。
- music source test 逐平台检查，可选临时完整下载。MCP 沿用 astra_help 和 astra_run。

## 0.81.1

- MCP 服务身份可显式获授 assets.read-owner，仅在 lib stats、lib find 和 lib where 查看本机 owner 的资产，保留其他主体的隔离。
- MCP 资产统计省略数据库地址。增加隔离测试和 Windows 部署说明。

## 0.81.0

- 新增 astra mcp serve。两个工具按需发现与执行命令，使用 HTTPS、受限角色和独立 CLI 子进程。详见 docs/MCP.md。

## 0.80.2

- 移植 Astra MCP 双工具服务，支持多个独立设备、Windows 直连与 Kura 映射。
- 个人观看历史可按服务账号分别授予统计和搜索权限，同步仍限所有者。

## 0.80.1

- 从 NAS 0.90.0 移植 B 站个人观看历史增量归档、检索与统计，保留原有在线查询。

## 0.80.0

- 新增 `beatsaver` 域：Beat Saber 地图查询（`search` / `latest` / `info`）。
  vr-s.net 只是前端，数据走 BeatSaver 公开 API（api.beatsaver.com，免登录、无人机验证）；
  `id` 就是游戏里输入的码。只做查询，不做下载/上传/账号写操作。

## 0.79.2

- `epic library` 修时长：playtime 接口实测返回 `[{artifactId, totalTime(秒)}]` 数组，
  按秒换算成分钟并以 artifactId 对齐 appName。此前的 dict 假设让时长全 0。

## 0.79.1

- `epic library` 修标题：`includeMetadata=true` 实测不回 metadata（全是 null），
  改为逐条查 catalog 接口补游戏名（并发 6）。此前列出来的是 `prod-fn`/GUID。

## 0.79.0

- 新增 `epic` 域：Epic 游戏库只读查询（`auth` / `login` / `logout` / `library` / `free`）。
  用来避免「Epic 送过、Steam 又买一份」；端点与公开 launcher client 取自 Legendary，不依赖其运行时。
- `epic free` 免登录，列本周/即将免费游戏。

## 0.78.6

### 修了什么

- `quark get` 直链下载 412：CDN 会校验请求头与签名时的一致性，带 `Referer` 反而被判签名不符
  （实测同一 URL：带 referer 412，只带 UA+Cookie 200）。下载阶段去掉 referer。
## 0.78.5

### 修了什么

- `quark get` 转存后取直链回 21001：转存任务报完成时根目录可能还查不到该 fid，新增 `resolveSavedFid()`
  按 fid / 文件名回查 root 列表（最多 15 次 × 1.2s）再取直链，替代原先只靠 `downloadUrls` 盲目重试。
## 0.78.4

### 修了什么

- `quark get` 直链下载稳定 412：直链 CDN 只认签名时的凭据组合，客户端 UA（`quark-cloud-drive/...`）在
  2026-12-10 实测被拒，换浏览器 UA + 同 cookie + referer 立刻 200。API 取直链仍用客户端 UA（大文件体积限制）。
## 0.78.3

- `music cloud put` 上传时用原文件名（换成 .mp3 后缀）当云盘文件名，不再暴露临时文件的时间戳名

## 0.78.2

- `music cloud fetch` 会等下载地址就绪（最长 120s，5s 一轮）
  - 实测刚上传完的条目数十秒内 `/api/cloud/dowonload` 回空 url，旧实现立刻报 CLOUD_DOWNLOAD_URL_MISSING
  - 5xx 继续轮询，4xx 直接报错不自旋

## 0.78.1

- 上传 info/v2 改为长超时（180s）并在 409 时给明确原因
  - 服务端要解析音频才算上传完成：实测 50MB 要 25–30s，旧的 15s 超时会把成功当失败
  - `409 上传文件的音频解析失败` 的真实含义是文件超上限 / 不是有效音频：实测 55MB、58MB 可传，
    60MB 起被拒（网关直接回 HTML 或 409）
  - `cloud put` 对超过 50MB 的文件给出接近上限的提醒，不做硬拦截

## 0.78.0

- 新增 `music cloud put` / `music cloud fetch`：把音乐云盘当通用存储（任意文件伪装成音频）
  - 容器 = 0.3s 静音 mp3（内嵌 base64，不新增运行时依赖）+ 魔数头（文件名 / 长度 / sha256 / 时间）+ 原始字节
  - 实测：167691 字节随机负载上传后，`/api/cloud/dowonload` 取回 md5 与原文件完全一致
  - `fetch` 校验长度与 sha256，头损坏 / 截断直接报错，不写半截文件
  - 已知代价：条目在客户端显示为无法播放的歌曲，网易云可能清理不可播放条目，别放唯一副本

## 0.77.1

- `music cloud upload` 判重分支修正：check 接口回的是一串 128 位十六进制内部 id，不是歌曲 id
  - needUpload=false 且云盘列表里已有同 md5 → 真重复，返回该条目真实 id（哈希放 checkId）
  - needUpload=false 但列表里没有（文件还在对象存储、条目被删过）→ 不重传字节，重新 info+pub 挂回去
  - 实测：删掉的云盘歌曲无法靠再传一遍恢复，旧实现会静默什么都不做

## 0.77.0

- `music cloud upload <文件...>`：把本地音频传进网易云音乐云盘
  - 五步流程：upload/check（md5 判重，已有同文件直接跳过）→ nos/token/alloc → NOS 直传 →
    upload/cloud/info/v2 → cloud/pub/v2；发布后才会出现在云盘列表
  - 标题 / 歌手 / 专辑默认读文件标签，读不出再按「歌手 - 歌名」拆文件名；`--song/--artist/--album` 覆盖
  - 支持 mp3 / flac / m4a / aac / wav / ogg
  - 实现细节：NOS 直传是 **POST**（不是 PUT）且 `Content-MD5` 必须用 **hex**（上游库的写法，不是 HTTP 规范的 base64）；
    走原生 fetch 传原始字节，不经过按域代理

## 0.76.0

- 新增 `music cloud`：网易云音乐云盘（我的音乐网盘）列表与批量下载
  - `music cloud` 列表 + 容量（`--all` 翻页 / `--search` 本地筛选）；返回 total / returned / truncated
  - `music cloud sync` 整盘或按关键词批量落库，复用 downloadTrack（命名 / 标签 / 歌词规则不变），
    已在库的按 song id 或指纹跳过；`--dry-run` 只统计
  - `music cloud rm` 两步确认删除（预览 + 5 分钟一次性令牌）
  - 实测要点：列表必须 `POST /weapi/v1/cloud/get` 且带 `csrf_token`，走 `/api/` 前缀时 offset 被忽略、
    永远只回前 10 条；删除 `code=404` 表示这首没删掉（重复删 / 不在云盘），不是接口不存在
  - 云盘曲目本来就能用 `music get wy:<id>` 单首下载，拿到的是上传的原文件；这次补的是批量入口

## 0.75.0

- 新增 `xianyu` 域：闲鱼消息只读采集与分析（`stats` / `sessions` / `messages` / `monthly` / `sync`）
  - `sync` 调 `/opt/data/scripts/xianyu_collect.py`，限速、只读，不发送/不擦亮/不下架
  - 数据落 PG `xianyu.*`；`monthly` 直接给趋势图用
  - README 补「闲鱼」小节；此前只有代码没有文档

## 0.74.0

- `music liked` 修限流：批量点红心不再连打请求
  - 已是目标状态的曲目直接跳过（不再发请求，86 首里常有一半已红心）
  - 每首之间 900ms 间隔；失败重试 3 次、退避 2.5s/5s
  - 返回新增 skippedCount / rateLimitedCount，方便判断是不是被限流
  实测：一次点 86 首时 30 首被 405 挡掉，改成逐首节流后全部成功。

## 0.73.0

- `music tag --musicbrainz`：对 Discogs 没覆盖的专辑查 MusicBrainz 艺人级 genres/tags（0.6 置信度）
- 有 Discogs genre 的曲目自动删除「语言推断出来的 genre」：J-pop/K-pop 原本等于「日文/韩文曲目」，
  与 Discogs 的真实风格并存会污染查询
- MB 走代理（直连 503），限速 1 请求/秒，专辑去重后每张 2 次请求

## 0.72.0

- `music tag --discogs`：用 Discogs 给出版音乐补 genre / style / label / release_year
  - 认证支持 Personal Token（Authorization: Discogs token=…）与两腿 key/secret，都不进日志
  - 按「艺人+专辑」去重后逐张查（认证 60 次/分钟 → 串行 1.05s 节流），484 首 ≈ 304 张专辑
  - Discogs 搜索模糊，必须校验：专辑名相似度 0.6 权重、艺人 0.25、年份 ±1 年 0.15，低于 0.6 丢弃
  - 结果写 music.tag，method=discogs；与我们自己的规则并存，冲突时可判断来源

## 0.71.0

- 新增 `music tag`：按元数据打标（language / genre / era / kind），写 music.tag 表
  - language 走字符集（谚文/假名/汉字/拉丁），genre 走歌手+专辑+标题关键词规则
  - 命不中就不写 genre，不硬塞；每条带 confidence 与 method=rule
  - 幂等，默认跳过已打标曲目，`--force` 重算

## 0.70.0

- `music vibe --m3u <路径>`：把挑出来的歌写成 M3U8（含本地文件，网易云歌单装不下 local 曲目）
  - 每首写 `#EXTINF:-1,歌手 - 歌名` + 绝对路径
  - 与 `--name` 可同时用：网易云歌单装 wy 曲目、m3u 带走全部

## 0.69.0

- `music analyze --scan-dir <目录>`：直接扫盘分析（B 站音频/手动放的文件），记 platform=local，
  native_id 用路径 sha1 前 16 位；title 取文件名、artists 取父目录名
- audio_feature 加 title/artists 列（PG 用 add column if not exists，SQLite 用 try/catch 兜住重复列）
- `music vibe` 改 LEFT JOIN tracks：本地文件也能出现在结果里，ref 形如 local:<hash>；
  歌手列把 JSON 数组拆成 "A / B"，空值给 (未知)

## 0.68.0

- 新增 `music vibe`：按 BPM / 能量 / 明亮度从 `music.audio_feature` 挑歌
  - `--bpm 120-180` / `>120` / `<90`，`--energy` `--bright` 取 low|mid|high，`--conf` 默认 1.2
  - 默认只列候选（带 `analyzed` / `matched` / `truncated` 口径，覆盖不全时给 warning）
  - `--name <歌单名>` 直接新建网易云歌单并把这些歌加进去（复用 playlist create/add）
  - 占位符按方言生成（PG `$n` / SQLite `?`），不能写死 `?`

## 0.67.0

- 新增 `music analyze`：算 BPM / 能量 / 动态范围 / 明亮度 / 节奏规整度并落库（幂等、可增量）
  - ffmpeg 解成单声道 22.05k float PCM，纯 TS 做 FFT + 谱通量起点 + 自相关测速，不引入新依赖
  - 表 `music.audio_feature`（SQLite 侧 music_audio_feature），主键 platform+native_id，带 analysis_version
  - **BPM 必须折倍频**：单峰自相关会把 120 BPM 测成 60；现在把所有峰折进 70–180 再按强度取最好，
    confidence 用「最好/次好另一个 BPM」，<1.2 视为不可信
  - 只算音频，不判断纯音乐（那件事走歌词 hasLyric）
- tests/music-dsp.test.ts：FFT 直流分量、120/90 BPM 合成节拍、静音不出 BPM、帧率常量

## 0.66.0

- 新增三个发现类只读命令：
  - `music recent [--limit]` 本周听歌排行（`/api/v1/play/record?uid&type=1`，weekData 带 playCount）
  - `music charts [--id] [--limit]` 排行榜列表（65 个榜）；给 `--id` 时复用歌单接口取曲目
  - `music fm [--limit]` 私人 FM（`/api/v1/radio/get`），一批按口味推的歌
- 三者都带 `--table` 与人眼想要的列（次数/歌名/歌手、榜名/更新频率）

## 0.65.0

- 新增 `music comments <ref> [--hot] [--limit] [--offset]`：读网易云歌曲评论（只读）
  - `GET /api/v1/resource/comments/R_SO_4_<id>` 实测可用（`/api/v2/...` 回 404）
  - 默认最新评论（时间倒序），`--hot` 看热评；带 `total`/`returned`/`truncated` 口径
  - 每条给赞数、用户、时间、正文；楼中楼条数在 `replyCount`

## 0.64.0

- 新增 `music playlist create|add|remove|rename|delete`：网易云歌单写操作
  - `create` / `add` / `remove` / `rename` 直接生效；`delete` 是两步确认（预览 + 5 分钟一次性令牌）
  - 走 `/weapi/playlist/*`，**必须带 cookie 里的 `csrf_token`**，否则一律 403 illegal request；老的 `/api/playlist/create` 即使带 csrf 也回 400
  - `add` / `remove` 接受 `wy:<id>` 或纯数字 id，重复添加幂等

## 0.63.1

`astra x doctor` 增加 `account` 检查：登录态有效不等于账号可用。

- 被封禁的账号，cookie 仍然能通过 `twitter status`，于是 doctor 报 healthy、`x status` 报 authenticated，
  而 `x feed` / `x search` / `x bookmarks` 一律返回空数组——调用方会把「账号被封」当成「没有内容」。
- 现在 doctor 会抓一次账号页，命中 suspended 就判 FAIL，并在 detail 里写明「cookie 有效但列表会全空」。

## 0.63.0

新增 `astra douyin lists` / `astra douyin sync`：把「喜欢/收藏」列表的抓取与入库收进 CLI。

- 以前是 skill 里两条 python 脚本（crawl 写 jsonl → ingest 拼 SQL 走 `db exec`），谁都记不住先后顺序，
  而且查之前要先看 jsonl 的 mtime 判断新鲜度。现在是 `sync` 一条命令抓全并 upsert，`lists` 直接查库给条数/最新一条/上次同步时间。
- 写库是幂等的：作品按 `aweme_id`、关系按 `(list, aweme_id)` upsert，重复跑不写重；
  本轮没见到的标 `active=false` 而不是删除，保留历史。
- 逐页落库而不是整轮结束才写：中途失败重跑能接着补，不会白跑 1400 条。

## 0.62.0

新增 `astra hupu player <名字>`：按选手看一场比赛各局评分，并给出整场汇总。

- 虎扑只提供「局」级分数（`lol_bo`），所以整场汇总是 astra 自己合的，两个口径都给：
  `weightedAvg`（按各局评分人数加权）+ `simpleAvg`（每局等权）
- 电竞（lol）自动展开每局（`lol_match` → `lol_bo`），篮球整场一个节点只出一行
- 不给 `--match` 时用该赛事最近一场有评分的比赛；名字精确匹配失败后做包含匹配，再失败列候选
- 实测 Bin 在 S 赛决赛（GEN 1-3 BLG）：第1局 8.2 / 32071 人 → 第4局 10.0 / 241256 人，
  四局合计 456229 人次，加权 9.86、简单平均 9.53（第一局被喷得很明显）

## 0.61.2

`hupu` 自测跑出四个洞，全修掉。

- `list --board <不存在>` 会被 302 到首页但仍返回 200，原来当成「这个板块有帖子」；现在比对最终路径，报 `HUPU_BOARD_NOT_FOUND`
- 删帖/隐藏帖在网页上是 200 + 提示页，`post` 原来静默返回空正文；现在识别提示文案报 `HUPU_POST_NOT_FOUND`
- `score` 支持 `类型:编号` 写法（`astra hupu score lol_bo:7932`），原来只收纯数字导致直接给节点编号没法用
- `doctor` 原来固定验热帖榜第一条，碰到纯图帖会显示「正文 0 字」；现在最多试 3 条找有正文的
- 18 条自测（正常 + 错误路径）全绿

## 0.61.1

`astra hupu score` 支持电竞评分：世界赛/联赛按**单局**给分。

- 电竞评分树的父节点是 `lol_bo`（单局，self 名叫「第 4 局」）而不是 `basketball_match`；
  父类型改为从赛程的 `scoreOutBizType` 推导，不再写死篮球
- 直接给节点编号时用 `--type` 指定父类型（默认 `basketball_match`）
- 缓存键改成 `type:no`，篮球和电竞不会撞号
- 实测：`--sport lol` 里有 46 场全球总决赛（入围赛 6 / 瑞士轮 33 / 淘汰赛 7）；
  抽查某场淘汰赛 375.1万人评分，单局 32 个条目（Bin 10.0 / 24.1万人、Knight 10.0、Viper 9.8）
- `worlds` / `msi` / `s` 这些 businessId 返回空——**世界赛挂在 `lol` 下**

## 0.61.0

`astra hupu match` / `astra hupu score`：虎扑赛程与球员评分（独立域名，匿名可用，不需要签名）。

- 接口来自 `bidabrain/hupuX` 的 `doc/api/match-score.md`（2026-09 实测），2026-11-17 复验通过：
  `match-api.hupu.com/…/getScheduleListByTagForH5`（赛程，419KB/27 天）+ `games.mobileapi.hupu.com/1/8.0.99/…/score_tree`（评分树）
- `hupu match [--sport nba] [--limit 10] [--date YYYY-MM-DD]`：比分、评分人数、当场最高分；`--sport list` 列出实测有数据的 12 个赛事
- `hupu score <matchId|比赛编号> [--refresh] [--top 20]`：一场的全部评分条目（均分/评分人数/评论数/分数分布/高亮热评），赛后数据固定，默认查库 `crawl.hupu_score`
- 解析层 `parseSchedule` / `parseScoreBoard` 是纯函数，`tests/hupu-score.test.ts` 用构造响应锁字段（含缺失字段保持 null）
- 已知约束：足球只有英超与世界杯；接口路径带客户端版本号，虎扑发版后需更新（`hupu doctor` 会探）

## 0.60.0

新增 `astra hupu` 域：虎扑社区只读（列表 / 正文 / 本地库搜索），匿名网页即可，不需要登录和代理。

- `hupu list [--board topic-daily] [--n 20]`：板块帖子列表；实测 `topic-daily`、`bxj`（步行街）、`nba` 都能打开（200 / 300KB 上下）
- `hupu post <tid|链接> [--refresh] [--chars 1200]`：正文；**默认先查库**，命中不发请求，`--refresh` 才重抓；纯图帖返回 `images` 计数
- `hupu find <关键词>`：只搜本地库（`crawl.hupu_post`），不打网络；返回 `total`（库内总量）与 `returned`
- `hupu boards` / `hupu doctor`：板块表与自检（列表 + 第一篇详情，页面改版会先在这里红）
- 解析层抽成纯函数 `parseList` / `parsePost`，`tests/hupu-parse.test.ts` 用固定 HTML 锁行为：列表按 tid 去重、标题序号洗掉、正文两副本去重、工具栏（推荐/评论/分享）与回帖不进正文
- 不做回帖（页面异步加载）、搜索（App 签名）、发帖点亮（登录态）。遇到人机验证直接 `HUPU_BLOCKED` 报错，不自动重试
- 频率：列表不缓存（内容一直在变）；批量抓取请配间隔与有界并发 —— 5 分钟那个说法来自小黑盒的实测约束，虎扑没测到，别照搬

## 0.59.1

`jm search --by` 补齐上游实际认的排序码：`latest / view / fav / popular / download / trending`。

- 实测 `o=mp`（人气）、`o=md`（最多下载）、`o=tr`（趋势）各自返回不同首条，不是摆设
- `t`（时间窗 a/t/w/m/y）服务端完全不生效：同样的排序下首条与总数一致，所以不暴露
- 依旧没有全站榜：空关键词返回 0 条

## 0.59.0

`jm search --by view|fav|latest`：按热度/收藏排序（上游未公开参数，实测有效）。

- `o=mv` 最多观看、`o=tf` 最多收藏，默认仍是 `mr` 最新
- 用途：找某个关键词（角色/作品）下**最热的几本**，替代 JM 没有的日榜
- 上游只对「非空关键词」返回结果（空查询 total=0），所以没有全站总榜；时间窗参数服务端不生效，
  别把它当"今日榜"宣传

## 0.58.9

**修：`mail code` 会把促销邮件里的 app id 当成验证码**

- 现象：Steam 愿望单特卖的邮件被抽出 `733050`（那是 `store.steampowered.com/app/733050/` 的商品 id）、
  GitHub 告警抽出 `2026`（日期年份）、DeepSeek 状态告警抽出 `2026`
- 现在先看整封信里有没有「验证码 / 激活码 / one-time code / security code / OTP」这类迹象，
  **没有就直接返回空**，不再按「6 位数字」的形状硬抽
- 顺带补了 `激活码` / `one-time` / `one time` 三个关键词（和风天气的注册激活邮件、VRChat 的一次性码）
- 新增 4 条固定向量：三类真实误报 + VRChat 一次性码 + 中文激活码

## 0.58.8

**新：`astra mail` —— 从邮箱里取验证码（IMAP 只读）**

- `mail login <名字> <邮箱>`：授权码走 stdin（不进 argv、不回显），先真连一次再落盘 `<ASTRA_HOME>/mail.json`（600）；
  QQ/163/Gmail/Outlook 按域名自动认 IMAP 主机
- `mail code [--minutes 10] [--from steam] [--wait 120] [--account qq]`：返回最新验证码 + 候选列表；
  `--wait` 每 5 秒查一次，来新邮件立刻返回（做两步验证时用）
- `mail list` / `mail accounts` / `mail default` / `mail logout` / `mail doctor`
- 抽取规则：关键词行 + 其后 3 行优先（Steam 客服支援码把码单独放一行）；再退到全文 6 位数字；
  字母数字混合码只在关键词附近取，订单号/运单号不会被误抓
- 只读：全部用 `BODY.PEEK[]`，取信不把邮件标成已读；不发信、不删信
- 自带最小 IMAP 客户端（`node:tls`，约 4 条命令的协议面），不引第三方依赖

## 0.58.7

- `vr groups leave` / `join`：上游只认 `POST`（`PUT` 回 405），改为 POST。

## 0.58.6

- `vr groups leave`：之前用 `/groups/{id}` 的 `isMember` 判「在不在群里」，而该字段上游不返回，导致所有群都被拒成 `NOT_A_MEMBER`。改成对照「我的群组」列表核对。

## 0.58.5

- `vr groups`：列表里的 id 之前是成员关系 id（`gmem_`），拿去 `vr groups info` / `leave` 会 404。现在改用 `groupId`（`grp_`），并把这些条目标成 `isMember: true`。

## 0.58.4

- `comic`：拷贝漫画支持登录令牌（`<ASTRA_HOME>/comic/copymanga-token.txt`，600）。有令牌时请求头带 `authorization: Token <token>`，账号身份下不再被当成破解版回 code 210；无令牌行为不变。

## 0.58.3

`pixiv top --limit` 上限 100 → 500。

- 按角色批量捞图时 `--limit 100` 直接 `INVALID_INPUT` 被打回（实测一次），而 `--pages` 本来就允许到 200，
  两处上限不对等；上限是能力、默认值不改（仍是 20）
- help 文案同步写明上限

## 0.58.2 — 2026-11-10

**改：漫画任务被限流时原地等，整本只通知一次**

- 现象：补《與你相戀到生命盡頭》第 2、4–8 卷的任务，拷贝漫画每下完一卷就回 code 210（约 1 小时）。
  以前这一项记失败、任务以「部分完成」收尾并发通知，到点再 `job resume` —— 一本 6 卷发了 6 条，内容只有数字在变
- 现在：`QuotaError` 在任务里等到源给的恢复时间（多留 60 秒）再接着下同一话，已下的页跳过；
  全部结束才走一次收尾通知。`astra comic job <id>` 的 `data.waiting` 写着在等哪个源、等到几点
- 等待期间可以 `job cancel`（每 30 秒醒来看一次）
- 兜底：同一话连续 6 次等完仍被拒、且一页都没下到，才记失败；每轮有进展就清零，不会因为「慢」被放弃
- 只改漫画域（`src/comic/jobs.ts`）；JM、音乐、B 站等任务不受影响

## 0.58.1 — 2026-11-10

**修：root 启动时写出的文件是 `---------- root:root`，SMB / Navidrome / hermes 都读不了**

- 原因：运维和 cron 用 `docker exec hermes astra ...` 调用时是 root；群晖 ACL 共享目录给 root 新建的文件和目录 mode 都是 000
  （和 umask 无关，`echo x > f` 也一样），而 hermes（uid 1000）在同一目录写是正常的
- 修法：进程一启动、打开任何文件之前，root 就切成 `ASTRA_HOME` 的属主（线上是 hermes:uucp）；后台 worker、ffmpeg 继承新身份
- 不切的情况：非 POSIX、本来就不是 root、`ASTRA_HOME` 属主就是 root、`ASTRA_KEEP_ROOT=1`；切失败只记进度不报错
- 存量的 root 文件不会自动改，用 `chown -R hermes:uucp` 修

## 0.58.0 — 2026-11-10

**运行状态并进同一个库；按领域懒加载**

### 一个库

- 曲库（`tracks`）、后台任务（`jobs` / `job_items`）、订阅（`subscriptions` / `subscription_runs`）、
  审计（`audit_log`）、调度（`schedules`）以前单独落在 `<ASTRA_HOME>/astra.db`，资产库在 `db-url` 指的 PG。
  现在都在 `openDatabase()` 那个库里：配了 PG 就是 PG，没配就是本机 `astra.db`（和以前一样）
- 迁移 `astra_0008_state_tables`：PG 上建七张表；状态表是 CLI 能跑的前提，**第一次打开时自动建**，
  不用等 `astra db migrate`（其它资产库迁移仍然要显式跑）
- 新命令 `astra db import-state [--from <astra.db>] [--dry-run] [--keep-source]`：把老 `astra.db` 的七张表搬进当前库。
  幂等（按主键跳过已有行），成功后源改名 `astra.db.migrated-<时间>` 留底。源里早期资产库的残留
  （assets / files / roots / events）不搬，结果的 `leftBehind` 报行数
- `astra doctor` 新增 `state`（必需：状态库连得上、表齐）与 `state-import`（老库还没搬时提示）
- `astra backup`：本机 SQLite 时照旧 VACUUM INTO；PG 时只备会话文件（结果里 `database: "postgres"`），
  库请用 `astra db backup`
- 0.57.0 的 JM 改名（comic → jm、manga → comic）在老 `astra.db` 里还没跑时，`import-state` 搬完顺带补上
- **升级要做的事**：部署后跑一次 `astra db import-state`。不跑的话新库是空的：曲库、任务历史、订阅都看不到
  （老文件原样在，跑了就回来）

### 懒加载

- `src/domains.ts` 只登记 `{ name, load: () => import(...) }`。跑 `astra music get` 只加载 music；
  `help <领域>` / `<领域> --help` 也只加载那一个。实测（NAS）：`version` 260→155 ms，`music have` 281→193 ms，
  `lol --help` 264→160 ms
- core 不再 import 任何领域（边界测试里的老账清零）：doctor 的分域检查、`astra login` 的登录状态、
  `lib adopt` 认漫画页的钩子，都改由领域在 manifest 里声明（`doctor` / `sessions` / `adoptIdentity`）；
  B 站画质名表下沉到 `core/video-quality.ts`
- 构建产物从单文件变成目录：`dist/astra.mjs` 是几行的入口桩，真入口和块在 `dist/releases/<版本>/`。
  **部署要拷整个 `dist/`**，然后换桩；调用方式不变（`node /opt/astra/bin/astra.mjs …`）
- 后台任务 worker 和 steam 挂机进程钉在启动时的版本目录上：部署中途换了桩，正在跑的任务也不会懒加载到新版本的块。
  调度（`schedule tick`）每次都走桩，跑最新版本

### 修

- `upsertAsset`：查完到插入之间另一个进程刚插了同一个 id 时（后台下载的 mirror 和 `lib scan --adopt` 同时跑）
  不再报 `duplicate key`、整批回滚

## 0.57.0 — 2026-11-10

**改名：JM 本子 `comic` → `jm`，`comic` 让给普通漫画（原 `manga`）**

为什么：`comic` 字面是「漫画」，却一直指 JM 本子；0.56.0 加普通漫画时只好另起 `manga`。现在按内容归位。

- 命令：`astra comic ...`（JM）→ `astra jm ...`；`astra manga ...` → `astra comic ...`。旧命令不保留别名
- 配置键：`comic.dir / comic.template / comic.concurrency`（JM）→ `jm.dir / jm.template / jm.concurrency`；
  `manga.dir` → `comic.dir`。环境变量 `ASTRA_COMIC_DIR`（JM）→ `ASTRA_JM_DIR`，`ASTRA_MANGA_DIR` → `ASTRA_COMIC_DIR`。
  **配置值不会自动搬**，升级时手动改（见下）
- 资产库迁移 `astra_0007_jm_rename`：`comic:*` → `jm:*`、`manga-*` → `comic-*`，files / events 跟着改；
  需要 `astra db migrate`
- 状态库：JM 订阅 kind `comic-album` → `jm-album`；任务 domain `comic` → `jm`、`manga` → `comic`（启动时自动）
- 本子识别文件 `.astra-comic.json` → `.astra-jm.json`：读的时候两个名字都认，重下一话时写新名并删旧名
- skills：`astra-comic`（JM）→ `astra-jm`；新 `astra-comic` 是普通漫画

升级步骤（线上）：

```sh
astra config set jm.dir "$(astra config get comic.dir)"   # 先把 JM 目录挪到新键
astra config set comic.dir <普通漫画目录>                  # 原 manga.dir 的值
astra db migrate
astra lib root list                                        # 存储根标签 comic → jm、manga → comic 手动改
```

## 0.56.0 — 2026-11-09

**新增 `astra manga`：普通漫画（本子类仍在 `astra comic`）**

- 两个源：`komiic`（繁体，单行本 + 单话，GraphQL；匿名每 IP 约 300 张 / 天）、
  `copymanga`（拷贝漫画，作品最全，连载 / 单行本 / 翻译组；没有额度，但请求太密会 code 210 限流约 1 小时）。
  协议参考 venera-configs 的 komiic.js / copy_manga.js
- `manga search / info / get / job / jobs / job cancel / job resume / doctor`：一项 = 一话或一卷，后台任务
- 落盘 `manga.dir`（`ASTRA_MANGA_DIR` 优先）：`<作品>/<分组>/<第01卷|第01话>/001.jpg`，`--cbz` 另打包；
  已有且魔数正确的页跳过，中断后 `job resume` 只补缺的页
- 额度 / 限流统一报 `RATE_LIMITED`（可重试），错误里写大约几点能 resume
- 网络：Komiic 直连不通，要把 `komiic.com` 加进 `proxy.include`；拷贝漫画只能直连，别加
- 拷贝漫画的设备号固定存在 `<ASTRA_HOME>/manga/copymanga-device.json`；接口间隔 1.2 秒、图片间隔 0.8 秒
- `lib root auto` 认 `manga.dir`

## 0.55.0 — 2026-11-09

**新增 `astra archive`：把 Hermes 会话写进 astra 自己的库**

- `astra archive sync [--state <state.db>] [--docs <目录>]`：读 Hermes 的 `state.db`（默认 `/opt/data/state.db`
  或 `HERMES_STATE_DB`），把会话、消息增量写进库里；消息条数和最大 id 都没变的会话跳过，适合 cron 反复跑
- 迁移 `astra_0006_hermes_archive`：PG 建 `hermes` schema（sessions / messages / documents），
  SQLite 用 `hermes_*` 前缀。全部 `if not exists`，线上已有的表重复执行无害
- 只写会话相关表，不碰资产表；先 `astra db migrate`，缺表时命令直接拒绝写入而不是半途报错
- 迁移带 `renamedFrom: '0005_hermes_archive'`：线上这些表早就由外部脚本按旧 id 建过并记了账，
  `db migrate` 只补记新 id、不重跑建表
- 为什么进 astra 而不是留在 scripts：会话存档现在每天由 Hermes cron 跑 Python 脚本，
  落的是另一套库；并到 astra 后一条命令就能查

## 0.54.0 — 2026-11-09

**漫画后台任务与连载订阅**（在原 `claude/comic-cli-446f14` 分支上编号 0.32.0；
那条线还带着一段 0.31.0，但 0.31.0 这个号在主线已经是「数据库 db exec」，合并时统一顺延）

- `comic get`：多话本默认开后台任务（`status: job_started`，`data.job.id`），单话当场下；`--background` / `--wait` 可强制
- 新增 `comic job <id>` / `comic jobs` / `comic job cancel` / `comic job resume`，任务也出现在 `astra jobs`
- 新增 `comic subscribe add / list / set / remove / run`：建订阅时现有话记为基线（`--backfill` 不记），按章节 id 求差只补新话；只把下成功的话记为已下；cron 调 `astra comic subscribe run`
- `comic search` 返回 `status`：`exact`（带 `pick`）/ `ambiguous`（带 `candidates`）/ `empty`
- 下载结果每话带 `registered`；漫画目录不是 lib root 时给 warning，提示 `lib root auto` + `lib adopt`
- 修：`music subscribe list / run` 会把 B 站和漫画的订阅行当成音乐订阅

## 0.53.1 — 2026-11-09

**漫画页进资产库，截断的图不算下完**（原分支编号 0.31.0，合并时顺延）

- `comic get` 落盘后用 `verifyImage` 验容器结构。不完整就重下一次，仍坏则删掉文件并报 `TRUNCATED`，不留半张图
- `already_have` 不再只数页数：缺页或截断的页会重下
- 登记 id 为 `comic:<本子id>_c<话数>_p<页码>`，和 pixiv / bili 一样走 `mirrorFile`
- `.astra-comic.json` 补上 `sort` / `albumTitle` / `authors`。`lib adopt` 读这个 sidecar 认领存量，不用重下；老文件没有 `sort` 时用章节目录名（`03` → 第 3 话）
- Hermes skill：`skills/lib/SKILL.md`（根、扫描、查找、校验、重复、认领）

## 0.53.0

内部重构：理顺 core 与领域的边界，为「按领域懒加载」做准备。**命令、参数、输出、配置键都没变**
（`tests/surface-golden.test.ts` 逐字节比对 help 全量清单与配置键表）。

- 共用的东西下沉到 core：`media/run.ts` → `core/ffmpeg.ts`（`probe` 一并从 `bili/ffmpeg.ts` 挪来，
  拆掉 media ↔ bili 的环）；`music/tags.ts` → `core/audio-tags.ts`（bili 写标签不再依赖 music）
- `lx/` 并进 `music/lx/`（洛雪音源只有音乐域用）；删掉 main.ts 里没用到的 import
- 每个领域一份清单 `src/<领域>/manifest.ts`，登记在 `src/domains.ts`；main.ts 不再逐个 import 19 个领域
- 新增 `tests/boundaries.test.ts`：core 不得新增对领域的依赖，领域只能依赖 core 和 `dependsOn` 里声明的领域。
  core 里剩下的老账（config 的派生路径、doctor 分域检查、sessions 登录汇总）列在白名单里，只许减不许加
- `scripts/bench-startup.sh`：启动耗时基线。0.52.0 实测中位数：`version` 261ms / `help` 269ms / `bili get --help` 210ms

## 0.52.0

新增小说域 `astra novel`：按书名找书，打成 EPUB 落到 NAS，可追更连载。
取代 `/opt/data/scripts/novel_get.sh` + `lnovel2epub` 那套 Python 脚本。

- 三个书源：8novel（繁体日轻，分卷齐、能搜）、lnovel.tw（繁体日轻，只认书号）、
  努努书坊 kanunu8（简体出版读物，靠本地书名索引，约 8,700 本）
- `search` / `info` / `get`（后台任务，`--wait`）/ `job` / `jobs` / `job cancel` / `job resume` / `index` / `doctor`
- 书名只在「完全同名且只有一条」时自动选，否则 `AMBIGUOUS` + 候选；日轻多卷不选卷报 `AMBIGUOUS_VOLUME`
- 章节先进 `<ASTRA_HOME>/novel/cache/`，全部到齐才打包；有一章缺就不出书（`NOVEL_INCOMPLETE`）
- 站点的下架提示（「因版權問題，文庫不再提供…」）认出来报 `NOVEL_TAKEN_DOWN`，不当正文打包
- 8novel 的同形字水印按 NFKC + 同形字表归一后识别，实测三种变体都删
- 繁→简用内置表（OpenCC 的 TSCharacters / TSPhrases，Apache-2.0，`src/novel/t2s-data.ts`）
- EPUB3 + NCX，自写 zip（mimetype 第一个且不压缩）；WebP 插图经 ffmpeg 转 JPEG
- 追更：`novel subscribe add|list|remove|run [--notify]`，复用 `subscriptions` 表，
  新增 `options` 列（每条订阅自己的卷 / 繁转简 / 插图选项，JSON）
- 完成后登记资产库：`kind = ebook`，`platform = novel-<书源>`；`lib adopt` 也认 `.epub` 了
- 配置：`novel.dir` / `novel.template` / `novel.concurrency`，环境变量 `ASTRA_NOVEL_DIR`

core 的改动（其它域受益）：

- `jobs`：新增 `finalize` 钩子（各项跑完后合成一个产物）与 `patchJob`。
  finalize 期间任务对外仍是 running，结束才落 done —— 轮询的调用方看到「已完成」时产物一定已写好；
  finalize 期间被取消以取消为准
- `jobs`：**修 bug**：刚建好、worker 还没起的任务被读一次就会被写成 `interrupted`
  （`createJob` 自己返回视图时 pid 还是空）。表现是建完立刻查进度看到「已中断」

## 0.51.0

pixiv 落盘改成「按作品分层」：`<root>/<userId>/<illustId>/<illustId>_pN.ext`。

- 动机：同一画师几百个文件平铺，多页作品的 p0/p1/p2 和别的作品混在一起，肉眼分不清归属
  （限制库 470 个作品里 185 个是多页，平均 3 页）
- 文件名仍带 illustId，旧脚本的 `*_pN.*` glob 照样能匹配；多出来的只是一层目录
- **兼容旧布局**：落盘前先查旧路径 `…/<userId>/<illustId>_pN.ext`，存在就搬进新目录并记为 skipped，
  升级后不会把整个库重下一遍
- 迁移动作不在 CLI 里做（一次性的事），用 `/opt/data/scripts/pixiv_migrate_work_dirs.py`

## 0.50.0

订阅命令自带通知：`music subscribe run --notify` / `bili subscribe run --notify` / `pixiv sub run --notify`。

- 只在**有新内容**时发一条摘要（音乐 +N 首 / B站 +N 个 / Pixiv +N 张），无新增不打扰
- 走 `core/notify.ts` 的多通道（飞书 / Telegram / 通用 webhook），不绑定宿主
- 目的：把「订阅追更」从 Hermes cron 脚本搬到 `astra schedule` 后仍然能通知

## 0.49.1

- `schedule list` 的上次/下次时间按本机时区显示（原来直接截 ISO，看到的 UTC 会比实际早 8 小时）

## 0.49.0

离开宿主也能用：内置调度 + 多通道通知。

- `astra schedule add|list|remove|enable|disable|run|tick`：间隔式调度，**无守护进程**，
  `schedule tick` 跑所有到期任务，交给 crontab / Windows 任务计划 / 任意调度器每分钟调一次
- 调度记录带 owner，受限主体只看得到自己建的；执行走分离进程，日志落 `<ASTRA_HOME>/logs/schedule-<名字>.log`
- `--every` 支持 `30s/30m/6h/1d` 或纯分钟数；`--cmd` 不写 astra 前缀，支持引号包参数
- 通知从「只支持飞书 webhook」扩到三通道：飞书（含签名）/ Telegram Bot / 通用 webhook，
  配置了哪个发哪个，都没配就静默跳过；新增 `astra notify providers`
- `notify test` 会回报各通道的配置状态

## 0.48.1

可移植性：把「本机路径假设」参数化，换机器不再直接坏。

- `lol save` 不再写死 `/opt/data/scripts/lol_save_match.sh`：新增配置 `lol.saveScript`，
  旧的默认位置只在存在时兜底，都没有就报 `CONFIG` 并给配置提示
- X 工具目录默认改为 `<ASTRA_HOME>/bin`（`ASTRA_X_BIN` / `x.bin` 仍优先），
  `/opt/data/venvs/x/bin` 降级为“存在才用”的兼容路径
- `doctor` 回显的 CLI 入口不再写死 `/opt/astra/bin/astra`，改读 `process.argv[1]`
- 迁移回填 NAS 音乐根前先检查 `/host-root/volume1/音乐` 是否存在，不存在就跳过并记警告，
  避免在别的机器上插一条指向空路径的 root

## 0.48.0

`pixiv info` 收多个 id，批量核验不再逐个起进程。

- `astra pixiv info <id> [id...] [--concurrency 2]`：一次调用查多个作品，返回 `{count, failed, items}`，
  items 的字段与单件调用完全一致（`--table` 出「id/标题/画师/页数/♥收藏/sl/错误」）
- 单个 id 的输出保持原样（不加 `--table` 时 JSON 结构与 0.47 一字不差）
- 单项失败只在该项写 `error`，不中断整批
- `mapLimit()` 有界并发（1..6，默认 2）：瓶颈是每条到 pixiv 的 TLS 握手（经代理 1–4 秒），
  并发只重叠等待，不提高请求频率，避免 429
- 为什么：按角色批量捞图时，核验 400 个候选要 400 次进程 + 400 次 TLS 握手，实测 28 分钟；
  改成一次调用后同样的量级降到几分钟

## 0.47.0

账户机制批次 3：授权体检、敏感读审计、白名单收敛（插件侧配合）。

- 新增 `astra auth doctor`：列「没有任何角色覆盖的公开命令」与「匹配不到命令的授权模式」，
  靠运行时命令注册表（`core/registry.ts`）避免 import 环
- 敏感读留痕：`x.media` / `x.search` / `lib.find` / `lib.where` / `db.query` / `media.transcode`
  成功后记一条审计；越权被拒记 `auth.denied`
- 命令注册表由 main 启动时注入，供需要完整清单的命令读取

## 0.46.0

账户机制批次 2：通配收紧、统计可见性、迁移命名空间、主体停用/清理。

- `matchScope` 改为按段匹配：`bili.*` 只命中下一段，不再意外放行 `bili.job.cancel` 这类深层命令
- `lib stats` 走与 find/where/events 相同的可见性规则（不 join assets 就拼不出条件，已统一加别名）
- 迁移 id 加 `astra_` 命名空间；新增 `renamedFrom` 处理已应用的旧 id（只补记，不重跑 DDL）
- 新增 `auth principal disable`（令牌立即失效、记录保留）与 `auth principal purge --yes`（显式清理，无外键靠它）
- 补 scope 匹配与迁移改名的测试

## 0.45.2

- `auth whoami` / `auth status` 的 `source` 如实反映令牌来源（file / env），不再一律写 env

## 0.45.1

- 修 `auth whoami` / `auth status` 在令牌已从环境删除后误报 owner：改为读主流程解析出的令牌
- （0.45.0 起的语义保持：无令牌 = `AUTH_REQUIRED`，不再是 owner）

## 0.45.0

账户机制 P0 加固：失败策略改为「默认拒绝」。

- **没有令牌不再等于 owner**：缺少/空/读不到令牌一律 `AUTH_REQUIRED`（退出码 3）；owner 必须用
  `astra auth owner-token` 显式签发到 `<ASTRA_HOME>/token`（600）
- 令牌解析后立刻从环境变量删除，普通子进程无法通过 `/proc/<pid>/environ` 继承；
  只有后台 worker 由父进程显式传回（worker 内部还会按任务 owner 再校验一次）
- 内部 `*_worker` 命令不参与角色判权（它只能由 `spawnWorker` 拉起），但 `runWorker` 里
  `jobRow()` 已带 owner 过滤，跨主体仍拿不到任务
- `cancelJob` / `resumeJob` 的 UPDATE 语句补 `owner` 条件，不再只靠读时过滤（防 IDOR）
- `db migrate` 的进度只统计本仓库定义的迁移，避免与同库其他工具的迁移互相干扰

## 0.44.1

修音乐订阅串到 B 站订阅：`subscriptions` 是三域共用的表，音乐侧没按 kind 过滤。

- `music subscribe list/run/find` 只认 `playlist` / `album` / `artist` / `liked`
- 之前 `bili-season` 订阅到点会被当成歌手 id 丢给网易云，每轮到点就报 `music.163.com 返回 HTTP 404`，
  还会用空快照覆盖 bili 那边的 `last_seen`
- `fetchSubscriptionTracks` 遇到未知 kind 直接报错并提示改用 `astra bili subscribe`
- 回归测试：塞一条 `bili-season` 进表，断言音乐列表/到点判断/查找都不含它

## 0.44.0

账户机制 M4（资产可见性）：库里每条资产带归属与可见性。

- 迁移 `0005_asset_visibility`：`assets` 增加 `owner`、`visibility`（默认 `private`）
- 新建资产写入当前主体；owner 看全部，受限主体只看 `owner=自己` 或 `visibility='public'`
- `lib find` / `lib where` / `lib events` 已按此过滤；别人的资产既不出现也不报「无权限」
- 存量资产 owner 为空，只有 owner 视角可见

## 0.43.0

账户机制 M3（任务可见性）：任务带归属，受限主体只看到自己起的。

- `jobs` 表新增 `owner` 列（末尾迁移）；建任务时写入当前主体
- `jobs` / `job <id>` 按主体过滤：owner 看全部，受限主体只看到 `owner=自己` 的任务
- 别人的任务一律表现为「不存在」，不泄露其存在与否
- 任务视图新增 `owner` 字段（老任务为 null，只有 owner 可见）

## 0.42.1

- `auth status` 的拦截状态改为 `on（M2）`，并说明「带令牌判权、不带令牌按 owner 全通」
- `auth whoami` 返回该主体的角色与 scope 数，便于确认权限面

## 0.42.0

账户机制 M2：权限判定（角色 + scope 模式，在下发点统一拦截）。

- 新增表 `astra_role` / `astra_grant` / `astra_principal_role`；scope 就是命令名换点（`bili get` → `bili.get`）
- 新增命令：`auth role add|list|grant|revoke|grants`、`auth principal grant|roles`
- 拦截点唯一：`main.ts` 下发前判权；owner 与不带令牌的本机调用全通，行为不变
- 带了无效/过期/吊销的令牌**直接拒绝**（`AUTH_INVALID_TOKEN`），不再静默回落 owner
- `help` / `version` / `auth whoami` / `auth status` 对任何有效令牌开放
- 拒绝时返回 `FORBIDDEN` 并提示该主体的 scope 数量，便于自查

## 0.41.0

账户机制 M1：身份、令牌、审计带主体。**这一版只记录，不做权限拦截**（M2 才开）。

- 新增 `astra auth`：`whoami` / `status` / `principal add|list` / `token create|list|revoke`
- 身份解析顺序：`ASTRA_TOKEN` → `<ASTRA_HOME>/token` → 本机 owner；没有令牌时行为与以前完全一致
- 令牌只存 sha256（`astra_token.token_hash`），明文仅创建时返回一次；支持 `--days` 过期与吊销
- `audit_log` 新增 `principal` 列，写操作能回答「谁做的」；老库按末尾迁移自动补列
- 主体/令牌表走 `core/db` 抽象层：配了 PG 就落 PG（多 bot 共享），否则落本机 SQLite

## 0.40.0

### 新增：订阅支持「我的红心」+ 自适应退避间隔

- `music subscribe add --liked [--base 5] [--max 640] [--factor 2]`：订阅红心歌单，不用给链接，
  账号 id 从会话里取；第一次只记基线（清空后重新点红心也不会把空列表当"全删"）。
- 退避：没新歌就按 `factor` 把下次检查拉长，封顶 `max` 分钟；一旦发现新增立刻回到 `base`。
  状态存 `subscriptions.current_min`，`--base 0` 关掉退避回到 `every_hours`。
- `music subscribe set <id> --base/--max/--factor` 可调参；`list` 里多一个 `adaptive` 字段。
- `music subscribe run` 对红心走 `likedIds` + 歌单详情，其余订阅行为不变。

为什么：红心是「听到喜欢就点」的即时动作，固定 24 小时轮询要么太慢要么太吵。
指数退避让「活跃时 5 分钟内跟上、冷场时一两天才查一次」，代价是 cron 要 5 分钟一调
（没到点的订阅在本地判断阶段就退出，不发网络请求）。

## 0.39.0

### 新增 `astra x`：把 X（Twitter）当数据源读

- `x login`（吃 Netscape cookies.txt 或 `auth_token=…; ct0=…`，也支持 stdin 管道）、`x logout`、`x status`、`x doctor [--install]`。
- 读：`x posts <账号>` / `x tweet <id|链接>` / `x feed [--type]` / `x bookmarks` / `x search "词" [--from/--since/--until/--min-likes/--has/--exclude]` / `x user <账号>`。
- 媒体：`x media <账号|推文链接|搜索链接>`，原图带 `name=orig`，落 `<素材根>/twitter/<账号>/<推文id>_<序号>.<ext>`，archive 记账重跑不重复。
- 刹车：`x pause` / `x resume`（写 `<ASTRA_HOME>/x-stop`）。

为什么是 spawn 而不是自研 GraphQL：X 的 queryId / feature flags 每次改版都变，twitter-cli 0.8.5 的
`search` 已经因此全 404，而 gallery-dl 还跟得上。所以时间线/单条/首页/书签走 twitter-cli，搜索与媒体走 gallery-dl，
astra 只做参数拼装、统一 JSON、限速与落库。工具在 `venvs/x`，`x doctor --install` 一句话补装。

踩到的坑：推文 id 是 19 位，超过 JS 的安全整数（2^53），`JSON.parse` 会把尾数抹平
（2118552452572348566 → …700），所以 gallery-dl 的输出先经 `quoteBigInts()` 再解析。

## 0.38.0

### 新增 `astra device`：设备清单 + 探活基准

- `device add/list/remove/check`，配置存 `<ASTRA_HOME>/devices.json`（600），首次自动登记本机 `nas`。
- `device check` 真跑 6 秒 720p x264 基准，把「实时倍率」写回配置，供任务侧排序。
- 能力标签（`ffmpeg`/`gpu`）决定谁能接哪类活；密码不落盘，走系统 ssh。

### 新增 `astra media shrink`：按目标体积压视频

- `media shrink <文件> --target-mb 28 --device auto`：按时长算码率，超了自动降高度（1080→720→480）。
- `--device auto` = 能力匹配 → 在线 → 不忙 → 实测倍率排序；远端失败自动回落本机。
- 典型用途：飞书单条 30MB 上限，发视频前先压到 28MB。

为什么：转码是重活，NAS 的 R2514 只有 1.4× 实时；PC 空闲时应该用 PC，不在线再降级本机，
而不是把机器写死在代码里。
## 0.37.0

### 新增 `astra llm`：一个可配置的 OpenAI 兼容端点

- `llm provider add|remove` / `llm providers` / `llm doctor`：base-url + key + 模型名存
  `<ASTRA_HOME>/llm-providers.json`（600，多端点、可指定默认），回显一律 `maskKey()`。
- `llm chat`：`/v1/chat/completions`，支持 --system / --temperature / --max-tokens。
- `llm image`：`/v1/images/generations`，binary 落盘（默认 `<ASTRA_HOME>/llm-out/`），返回 path。
- `llm edit`：`/v1/images/edits`（multipart 自己拼，不依赖 FormData），端点不支持时回 404。
- 上游错误只带前 300 字且 key 打码；`doctor` 探活失败不抛异常，把原因带回 JSON。

为什么要这个：换端点/换模型不该改代码。一次配置，之后文本、文生图、图生图共用一条通道。

# Changelog

## 0.36.0 — 2026-11-05

**`astra heybox game`：游戏库查询（评分 / 现价 / 史低 / 关注数）**

- 名称先走 `/game/search` 取 appid，也可以直接给 steam appid
- 详情走 `/game/get_game_detail`：评分、价格（现价/原价/史低/折扣）、关注数、评论数、平台、简介
- 落 `crawl.heybox_game`，**6 小时内读库**（价格波动不频繁，没必要每次打接口），`--refresh` 强制刷新

这两个游戏接口匿名可用，不受详情接口那套 5 分钟限制。

## 0.35.0 — 2026-11-05

**`astra heybox` 落库：帖子只抓一次，之后都读本地库**

- 新表 `crawl.heybox_post` / `crawl.heybox_comment`（习惯字段拆列 + raw 兜底，沿用 lol/douyin 的思路）
- `heybox post <链接>` **默认先查库**，命中直接返回（`source=cache`），不再请求接口；
  要强制刷新用 `--refresh`
- `heybox find <关键词>`：本地模糊搜已存帖子（标题/正文/作者），完全不碰网络

动机：详情接口 5 分钟一次、撞码会被锁，而用户的真实用法是「发一条链接，看一下内容」——
存下来以后同一个问题不用再冒险请求。

## 0.34.2 — 2026-11-05

**`heybox post/comments` 修正评论结构 + 验证码冷却**

- 评论实际是「嵌套一层」：`{comment: [{commentid,userid,text,imgs,create_at}, …]}`，
  第一项是主楼、后面是楼中楼，现在会拍平再取
- 评论只有 `userid`，没有昵称（补昵称要再打用户接口，撞验证码不值得）
- 正文 `text` 是 JSON 富文本块：text 块拼正文、img 块取图，已解析
- 详情接口实测**同一账号约 5 分钟只能打一次**，触发后写 `heybox-cooldown.json`，
  冷却期内直接拒绝，不再撞接口

## 0.34.1 — 2026-11-05

**`astra heybox` 接登录态：帖子详情与评论**

- `heybox login <cookie>` 存 `<ASTRA_HOME>/heybox.json`（600），并用「消息列表」接口验一次登录态
- `heybox status` / `heybox logout`
- `heybox post <linkId>`：正文 + 图片 + 首屏评论；`heybox comments <linkId>`：分页评论
- 登录态请求之间强制 5 秒间隔——小黑盒频率一高就弹验证码
- 仍然不实现写接口（评论/发帖）：那是账号全权操作，风控落在用户号上

## 0.34.0 — 2026-11-05

**新增 `astra heybox` 域：小黑盒社区只读查询**

- `heybox feed [--limit] [--offset]`：首页信息流
- `heybox search <关键词> [--limit] [--offset]`：全站搜索（只保留帖子类结果）

签名算法（`hkey` / `_time` / `nonce`）移植自 MIT 许可的 Insect-rippler/XIAOHEIHE_MCP，
附 8 条固定向量做回归，签名改动会先红单测。匿名即可读：feeds 与 search 实测可用；
`link/tree`（帖子详情+评论）匿名会回 `show_captcha`，需登录态，v1 未接。

## 0.33.5 — 2026-11-04

**`pixiv info` 输出 `aiType`（1 = 非 AI / 2 = AI 生成）**

pixiv 要求作者投稿时自报 AI 生成，接口 `/ajax/illust/{id}` 里就是 `aiType`。普通排行榜不含 AI 作品
（实测日榜抽样 175 个全为 `aiType=1`），但搜索、画师作品列表、AI 专用榜会混进来，所以详情里带上，
调用方自己决定要不要筛。

## 0.33.4 — 2026-11-04

**`pixiv rank` 的 `--limit` 上限 200 → 500**

官方日榜一共 500 个作品（10 页 × 50），但校验卡在 200，`--pages 10 --limit 500` 直接报
`--limit 必须是 1..200`，功能上取不到 200 名以后的图。现在放宽到 500，`--pages` 的上限本来就是 10，
配合起来正好覆盖整榜。默认仍是 50，不影响任何现有调用。

## 0.33.3 — 2026-11-03

**新增 `astra cloud` 域：夸克 / 百度共用一套接口**

抽了 `src/cloud/types.ts` 的 `CloudDrive` 接口（list/stat/mkdir/move/remove/downloadTarget + capabilities），
两个实现：

- `src/cloud/quark.ts`：薄壳，底下仍是跑通的 `quark/api.ts`，网络行为一点没改
- `src/cloud/baidu.ts`：新写。只吃 OAuth `access_token`（30 天）；下载直链必须带
  `User-Agent: pan.baidu.com` 且要把 token 拼回 dlink；移动/删除是异步任务（返回 taskid）

命令：`cloud ls / stat / mkdir / mv / rm / get / login / logout / status`，
统一用 `--drive quark|baidu` 切换，路径按 `/` 写。

**没有动 `astra quark` 的任何子命令**——那套依赖夸克专属索引与分享转存，抽象成通用接口会磨平两边差异。

百度侧实测限制：非会员限速几十 KB/s，只适合整理搬运；`errno -6/-7/-9/31066` 都做了中文解释。

## 0.33.2 — 2026-11-02

**`lol rank <名字#TAG>`：实时查任意召唤师的当前段位**

原来 `lol rank` 只读自己的快照。现在给一个「名字#TAG」就实时打
LCU `/lol-ranked/v1/ranked-stats/{puuid}`：

- 实测对**任意 puuid** 都回 200（抽样 2,700 个玩家零失败），不限好友
- 一次返回单双 + 灵活两套：段位 / 段位内 LP / 胜 / 负
- 没有批量接口 —— 一个玩家一个请求，批量打标要限速（见 `lol_rank_scan.sh`）
- 结果不入库：别人的段位混进自己的快照会污染 LP 曲线

顺带修：`lol rank` 无参数时日期打印成 `Mon Nov 02 2026 00:00:00 GMT+0800`，
现在统一成 `2026-11-02 00:00`（`timestamptz` 被驱动还原成 `Date`，旧代码只判字符串）。

## 0.33.1 — 2026-11-01

**`lol player <名字#TAG>`：查任意召唤师，包括「隐藏战绩」的**

LCU 的 match-history 对隐藏账号只给 `gameCount` 不给 `games`（实测某好友 LCU 0 局、SGP 5 局），
所以改成走 **SGP**（Riot 的战绩服务，Akari 的「查隐藏战绩」也是这条路）：

- 用 LCU 的 `/entitlements/v1/token` 换 SGP 的 Bearer token
- 大区从客户端命令行的 `--rso_platform_id`（HN1 / TJ100 …）取 —— `/riotclient/region-locale`
  在国服只会回 `TENCENT`，不能直接用
- 国服 SGP 主机是 `{大区}-k8s-sgp.lol.qq.com:21019`，不是 riotgames.com
- `match-history-query/v1/products/lol/player/{puuid}/SUMMARY` 拿 match_id 列表，
  `.../lol/{matchId}/SUMMARY` 拿整局 10 人数据

踩坑：
- PowerShell 脚本里**不能有中文注释**：PS 5.1 按 ANSI 读脚本，中文变乱码后能把后面整段代码吞掉
  （表现为变量莫名是空），所以 PS 模板保持纯 ASCII，解释写在 TS 注释里
- 命令行参数在 `CommandLine` 里是**带引号**的（`"--rso_platform_id=HN1"`），匹配前要先 `Trim('"')`
- 老对局的文件可能已在 SGP 归档：列表给 id、取详情 404 `match file not found`，
  这时返回里会给 `warnings` 说明有几局取不到，不要当成 0 场

## 0.33.0 — 2026-11-01

**新增 `lol` 域：借 PC 上客户端的 LCU 拿国服战绩，落库后可查可统计**

国服（腾讯/WeGame）没有公开的战绩接口，Riot 官方 API 也不覆盖国服。唯一干净的数据源是
**客户端本地的 LCU**（`127.0.0.1:<port>` + Basic 认证），而它只监听回环地址，所以
NAS 上的 astra 必须先 `ssh` 到 PC，把采集脚本推过去跑，再把 JSON 取回来解析入库。

- `lol sync [--pc <host>]`：抓最近约 21 局 + 段位，写 `crawl.lol_match` / `lol_rank_snap` / `lol_summoner`
- `lol history [--limit] [--champion] [--queue] [--win|--loss]`：查库，PC 关着也能用
- `lol stats [--days 30] [--by champion|queue]`：总胜率、英雄池、队列分布
- `lol rank`：每日段位快照
- `lol champions [--refresh]`：Data Dragon 拉英雄 id→中文名
- `lol doctor`：分清「PC 不通 / 客户端没开 / 库是空的」

踩出来的几个坑：

- **PowerShell 5.1 的 `Invoke-RestMethod` 打不通 LCU**（远程主机已关闭），`curl.exe -k` 一次就 200；
  所以采集脚本用 curl，而不是原生 cmdlet
- 端口和令牌只在 `LeagueClientUx.exe` 的命令行里（`--app-port` / `--remoting-auth-token`），
  客户端每次重启都变，不能缓存
- LCU 的 `begIndex/endIndex` **无效**：试到 100 返回的还是同一批 21 局 → 长历史只能靠定时同步累积
- 出装列原本用 `int[]`，但 astra 的 SQL 是方言中性的，写入只能给 JSON 字符串，PG 会报
  `malformed array literal`；改成 text 存 JSON
- PG 的 `timestamptz` 被驱动还原成 `Date` 对象，只判 `typeof === 'string'` 会让日期全变 null

## 0.32.0 — 2026-11-01

**新增 `douyin` 域：视频 / 图文 / 热榜 / 收藏，纯 HTTP、零依赖、不需要浏览器**

抖音的 Web 接口现在有两道门：详情、收藏这类路径要 `x-secsdk-web-signature`，
而分享页 SSR（`_ROUTER_DATA` → `videoInfoRes`）那条老路已经只剩空壳。这一版把签名算了出来，
所以不装 Playwright、不跑 a_bogus 的 VM、也不用登录就能下视频和图文。

- `douyin get <链接|ID>...`：视频与图文通吃，短链自动解 302；`--quality` / `--out` / `--dry` / `--force`
- `douyin info <链接|ID>`：元数据 + 全部档位（明确标 `audio:false` 的 h265 档）
- `douyin hot [--limit]`：热榜（免签名）
- `douyin related <ID>`：相似推荐（免签名）
- `douyin fav [--limit] [--keyword] [--download]`：自己的「收藏」列表，可顺手下载
- `douyin login` / `whoami` / `logout` / `doctor`：cookie 导入（扫码已不可用，SSO 现在只用 SPA + bdms 签名）

实测出来的几个关键点，都写进代码注释了：

- **签名是纯函数**：`md5(uifid_timestamp_SALT_query)`，`uifid` 传随机 76 位 hex 也能过（10/10），
  所以只要 `ttwid`（ttwid.bytedance.com 白领）+ 随机访客 id，就能签出平台认可的请求。
- **h265 档没有音轨**：`1080_1_1` / `720_3_1` 用 ffprobe 看只有 hevc 一路流。
  选档一律先筛 `is_h265 === 0`，`normal_1080_0` 这类才是 aac+h264 合一的单文件。
- **图文原图在 `url_list` 最后一个**：前两个是 `tplv-dy-aweme-images:q75` 的 webp，
  `download_url_list` 是 `tplv-dy-water-v2` 带水印版，两者都不能用。
- **200 + 空 body 是被风控挡了**，不是「没有数据」：统一抛 `DOUYIN_BLOCKED` 并标 retryable，
  避免把它当空列表静默少下。
- `related` 只认固定 `count=10`（`count=12` 直接回空），所以固定 10 再本地截断。
- 文件名是「作品 id + 标题（截 24 字、去话题与表情）」，同一 id 已存在就跳过。

## 0.31.4 — 2026-11-01

**`quark` 补齐单点文件操作：`tree` / `mkdir` / `mv` / `rm` / `clean` / `tidy`**

之前整理网盘只能靠 `plan`/`apply`（批量清单），「把这个目录挪过去」这种单点操作没有命令，
只能临时写 python 脚本直连 API。现在全部收进 CLI：

- `quark tree [目录] [--depth 2] [--full] [--by ext]`：实时读盘的目录树
- `quark mkdir <路径>`：建目录，父级自动创建
- `quark mv <源...> <目标目录>`：移动文件或目录，目标不存在会自动建
- `quark rm <路径...> --yes`：删除进回收站（不带 `--yes` 报错而不是静默删）
- `quark clean <目录> [--apply]`：递归没有文件的空目录（默认只列）
- `quark tidy <目录> [--apply]`：子目录按类型归档，关键词白名单，认不出的不动

几个实现要点：

- **`tree` 默认不递归统计**：实测 `来自：分享` 下每个子目录都递归扫一遍要几百次请求、直接超时。
  默认只展开并被标记 `(未展开)`，合计值带 `≥` 前缀（表示只是下限）；`--full` 才递归统计。
- **`tidy` 必须先排除分类目录自身**：目录名 `软件` 会命中关键词「软件」，否则会「移动到自身」，
  夸克回 `23003 move file fail:[移动至对象不能包括自身]`。
- **`mkdir` 不是幂等的**：同名目录已存在时 `POST /file` 返回非 0，紧接着的回查又可能查不到，
  所以统一走「查 → 建 → 回查 → 重试」，不把 POST 的 code 当结果。
- `listDriveOnce` 加了 `page` 参数并抽出 `childrenAll()`，翻页终止条件仍是「本页 <100 或没有新条目」
  （`file/sort` 的 `total` 经常是 null）。

## 0.31.3 — 2026-11-01

**新增 `bili groups` / `bili group`：B 站关注分组**

- `bili groups`：列出所有分组和人数（`tagid -10` 特别关注、`0` 默认分组是内置的）
- `bili group <名字|tagid>`：看某一组里的人，支持部分匹配
- 名字匹配到多个分组时报 `AMBIGUOUS_GROUP` 并列出来，**不自己挑一个**（挑错了用户会以为看到的是另一组）
- `/x/relation/tag` 的 `data` 是**扁平数组**、没有 total，总数只能从 `/x/relation/tags` 的 `count` 取
- `resolveGroup()` 纯函数 + 6 个单测（其中「多组匹配必须报错」当场抓到一个 return 写错的 bug）

## 0.31.2 — 2026-11-01

**新增 `bili relation` / `bili following` / `bili fans`：B 站关注与粉丝**

- `bili relation`：关注数 / 粉丝数 / 黑名单，带 `--mid` 可查别人（公开统计免登录也准）
- `bili following` / `bili fans`：列表，默认 50、上限 500，每页 50 翻页
- 隐私与风控分开报错：`-403` → `BILI_PRIVATE`（对方设了隐私），`-352/-412` → `BILI_RATE_LIMITED`（retryable）
- 拍平逻辑抽成 `mapRelationUser()` 纯函数，注销账号没有 `uname` 时退回 `mid<n>`，不让名字变空

## 0.31.1 — 2026-11-01

**`db query` 修 `show` / `pragma` / `explain` 被强加 limit 导致语法错**

- 之前所有只读语句都会补 `limit N`，`show timezone` 会变成 `show timezone limit 100` → PG 报语法错
- 现在只对 select / with 补 limit

**顺带**：PG 时区三层已统一到 `Asia/Shanghai`
（服务端 `postgresql.auto.conf` + database 级 + 新连接验证）

## 0.31.0 — 2026-11-01

**数据库：`db exec` 跑 SQL 文件 + 用户表 schema 版本管理**

以前只有 `db query`（一条一条敲），批量建表/灌数据只能循环。补上三块：

- `db exec <file.sql> [--write] [--no-tx] [--dry-run]`
  - 按分号切语句，跳过字符串 / 引号标识符 / `--` 与 `/* */` 注释 / PG `$$` 与 `$tag$` 里的分号
  - **默认整包一个事务**：一条失败全回滚（实测 bad.sql 里 create 成功、后续 insert 报错，表没留下）
  - 文件里有写语句才要 `--write`；`--dry-run` 只列语句不连库
- `db schema init | status | apply`：用户自己的迁移管理（`_astra_schema` 表）
  - 迁移文件放 `<ASTRA_HOME>/db/migrations/*.sql`，按文件名升序
  - 每文件一个事务，记录 name / checksum / duration
  - **drift 检测**：历史迁移被改过默认拒绝继续（`--force` 放行）
  - `status` 分 pending / applied / drift / missing 四态
- 新增纯函数 `splitStatements()` / `isReadonly()`，配 8 条单测

## 0.30.0 — 2026-11-01

**`bili ranking` 分区排行榜 + `bili fav` 收藏夹写入**

- `bili ranking [--rid 全站|动画|游戏|…|数字] [--limit 20] [--rookie]`
  走 `/x/web-interface/ranking/v2`，免登录免签名；一次固定约 100 条，`--limit` 本地截断。
  分区名维护成一张表（全站/动画/番剧/国创/音乐/舞蹈/游戏/知识/科技/运动/汽车/生活/美食/
  动物/鬼畜/时尚/影视/娱乐/电影/电视剧/纪录片/虚拟UP），传数字直接透传。
- `bili fav list` 列自己的收藏夹（id / 名称 / 视频数）
- `bili fav add|remove <BV> --folder <id>` 收藏夹写入：`POST /x/v3/fav/resource/deal`
  - 写操作硬要求：登录 + cookie 里的 `bili_jct` 当 csrf；缺了分别报 `BILI_NOT_LOGGED_IN` / `BILI_NO_CSRF`
  - 只动指定收藏夹，不批量，避免触发风控
- 纯函数单测 5 条（分区名解析、条目拍平、csrf 提取）

## 0.29.1 — 2026-11-01

**`quark` 域：下夸克分享**

分享链接直接列目录、挑着下，不用再手写 python 脚本。

```
astra quark ls "https://pan.quark.cn/s/xxxx" --tree
astra quark get <链接> --out /host-root/volume1/AI模型 --only vae,loras
astra quark cookie set "<cookie>"
astra quark doctor
```

实现要点（都踩过，写下来免得下次重犯）：

- 夸克**没有分享直链接口**（`share/sharepage/download` 是 404），要拿能跑的直链只能
  「转存到自己网盘 → `file/download`」，所以中间那步转存是必须的；下完立刻删副本，不占用户空间
- `stoken` 与 `share_fid_token` 同一次会话绑定，取 token → 列目录 → 转存必须用同一串，
  中途重新取 token 会报 `41020 token 校验异常`
- 大文件（>100MB）取直链必须伪装官方 PC 客户端 UA，浏览器 UA 直接 `23018 download file size limit`
- 转存刚完成时 fid 可能还没就绪（`21001 file not found`），取直链要重试而不是当失败
- CDN 下载校验 cookie，缺了回 412
- 删除副本的参数是 `filelist` 而不是 `fids`，且不能与 `current_dir_fid` 同时出现

- 并发下载（`--concurrency 1..3` / `quark.concurrency`）：**默认 1**。实测单账号带宽封顶约 15MB/s，
  多流不叠加（2 并发下 460MB 反而 74s vs 串行 42s）；且夸克并发转存时后一个任务的 fid 偶尔永远不落地
  （取直链恒 21001）。所以并发只作为可选，失败的再串行兜底重试一次，保证不漏文件

## 0.29.0 — 2026-11-01

**`bili comments`：看视频评论**

以前想读评论只能手写 wbi 签名脚本。现在一条命令：

```
astra bili comments BV1gKnP67Er9 --limit 20
astra bili comments <链接> --sort time --replies
```

- 走 `/x/v2/reply/wbi/main`（无签名的老接口已废弃），必需 wbi 签名
- `--sort hot|time`：热门（默认）/ 时间倒序
- `--limit`：默认 20，上限 100；单页最多 49 条，会自动翻页取够
- `--replies`：展开二级回复（接口只给前 3 条）
- 输出含 `total`（接口报的总数）与本页 `count`，能对账
- 未登录也能看，条数不全；带 cookie 更完整
- 拍平逻辑抽成 `mapReply()` 纯函数，配 4 条单测（字段缺失、空白折叠、rpid 类型混用）

## 0.28.4 — 2026-11-01

**挂时长进程不再被一次网络瞬断弄死**

- `steam _idle-worker` 的 `error` 事件原来直接 `process.exit(1)`：代理 reload、
  切节点、丢包造成的一次瞬断就会让挂机掉线（2026-11-01 一小时内掉了两次）。
- 改为退避重连 10s → 30s → 60s，三次都失败才退出，交给看门狗补挂。
- 顺带：状态文件会写「N 秒后重试，第 k 次」，看 `steam idle status` 就能知道是在重连还是真死了。

## 0.28.3 — 2026-10-31

**`lib scan --adopt`：孤儿自动入库**

外部工具（qb、gallery-dl、手工拷贝）写进来的新文件，巡检时直接收编，不用再手动跑 adopt。

- `scan` 新增 `--adopt`（默认关闭，纯对账不产生副作用）
- 认领逻辑抽成 `adoptEntry()`，`adopt` 与 `scan --adopt` 共用，避免两处漂移
- 结果多两个字段：`adopted`（数量）、`adoptedItems`（前 20 条明细）
- 巡检 cron 已改成 `lib scan --adopt`，**只报移动/丢失，不报收录**（收录是静默的）

顺带修：空 root 的「图片库判定」用 `>` 导致 1 图 1 视频的目录被判成视频库，
jpg 被当封面跳过。改成 `>=`。

测试 497 全过（新增 4 个 scan --adopt 用例）。

## 0.28.2 — 2026-10-31

**`.gif` 也算图片资产**

官方活动图里大量动图，`adopt` 的图片白名单没有 gif，导致它们永远不入库、
每次对账都被当成孤儿（线上实测 237 个）。

- `adopt` 的扩展名清单加 `.gif`，`kind=image`
- 测试 493 全过（新增 1 个用例）

**顺带：扫描跳过 `#recycle` / `_索引`**

回收站和清单索引目录里永远不会有资产，之前 `_索引/*.jsonl`、`#recycle/desktop.ini` 每次都被当孤儿。
现在直接跳过这两个目录。

结果：孤儿 **237 → 0**（6370 个文件，对账 2.6 秒）。


## 0.28.1 — 2026-10-31

**修 `pixiv pull --quality regular` 对 png 原图全部失败**

- `regular` 通道拿的是 pixiv 的 `/c/540x540_70/...` 缩略图，**它永远是 JPEG**；
  而完整性校验用的是原图扩展名（`page.ext`），于是所有 png/gif 原图都报
  「不是 PNG（签名不对）」→ `TRUNCATED` → 落盘失败。
- 实测：2026-10-31 日报 50 个里 22 个没下来，全是 png 原图。
- 修法：`regular` 一律按魔数嗅探校验，原图仍按扩展名验。

## 0.31.0 — 2026-10-31

**对账不再复读：丢失只报一次**

事故：28 个 flac 被删后，10 分钟一次的巡检把同一批当「丢失」再报一遍，从早上刷到下午。

- `scan` 的 missing 结果**只包含状态迁移**（present → missing），已经 missing 的记录不再重复上报
- 原路径回来的文件补 `revived` 事件（以前是静默改回 present，丢了又回来完全没痕迹）

测试 492 全过（新增 2 个用例：只报一次、回来再丢会重新报）。

## 0.30.0 — 2026-10-29

**下载完整性校验：截断的图进不了库**

起因：日报发图时 Telegram 报 `IMAGE_PROCESS_FAILED`，追下去是 `astra pixiv pull`
存了一张**截断的 PNG**（header 完好、解码失败），整组 10 张被顶掉。

- 新增 `src/core/imagecheck.ts`：按容器结构校验，O(1) 只读头尾
  - PNG 必须以 `IEND` 块结尾（截断的 PNG 一定没有）
  - JPEG 必须有 `FF D9`；GIF 必须有 `0x3B`
  - WebP 的 RIFF 长度字段必须等于实际长度 - 8
  - 未知格式按魔数嗅探，认不出就放行（不凭空拦人）
- `downloadImage()` 增加 **Content-Length 比对**：声明 4.9MB 实收 2.3MB 直接判 TRUNCATED
- `pixiv pull` 落盘前校验，坏图**重下一次**；仍坏则原图退 1200px；都不行就报 failed，
  **绝不留半张图在库里**

测试 490 全过（新增 9 个校验用例 + 一张真实截断夹具 `tests/fixtures/truncated.png`）。

## 0.29.0 — 2026-10-29

**墓碑认回 + 读时自愈：文件怎么挪都能自己接上**

- **墓碑**：扫不到的文件标 `missing` 但保留指纹，不删记录（git-annex 的 location log 思路）
  - 同 root 换名放回 → `revived`
  - **跨 root 搬家 → 也能认回，`root_id` 跟着改**（新增全局墓碑索引，绕过按 root 的 size 剪枝）
- **读时自愈**：`lib where` 查询时 `lstat` 每个位置，存在就修回 `present`，
  不存在立刻标 `missing`，不用等巡检
- 事件区分 `moved` / `revived`，`via` 记 inode / fingerprint / read-repair

实测（真实文件，不经 CLI 直接 `mv`）：

```
mv pixiv/31339955/100357556_p0.png → 本子/_跨root测试/moved.png
lib where   → 立刻 missing（read-repair，0 次扫描）
lib scan --root comic → revived，342ms，root 从 pixiv 变 comic
mv 回来 → scan 后 again revived，全库 missing 回到 0
```

踩坑两条：

- **`moved` 数组漏 push**：`revived` 分支只发事件没进结果，调用方看到的是「什么都没发生」
- **空 root 把图片当 sidecar 跳过**：`imageRoot` 靠库里的记录判断，空目录没有记录 → jpg 被跳过，
  跨 root 复活永远失败。改成空 root 时按盘上文件类型分布判断

测试 481 全过（新增 4 个 heal 用例：同 root 复活、跨 root 复活、读时自愈两个方向）。

## 0.28.0 — 2026-10-29

**扫描提速 9.5 倍 + 零拷贝移动识别（抄 restic / Filebeat 的作业）**

- 迁移 `0004`：`files` 增加 `dev` / `ino` / `mtime_ms`
- **size + mtime 都没变就跳过读内容**（restic / Nextcloud 的判据）：2045 个文件
  从 **110 s 降到 11.5 s**
- **inode 命中直接判移动**（Filebeat 的 `native` 身份）：同盘 rename 一个字节都不用读，
  实测 841 ms 完成对账并认回；事件里带 `via: inode`
- inode 只当线索不当身份（Filebeat 文档明说设备号在 LVM / 网络共享 / 容器里会变），
  不命中继续走指纹
- 已知边界：内容变了但 size 与 mtime 都没动 → 检测不到，只能靠 `lib verify` 抽样

踩坑：PG 的 `bigint` 走 JSON 是**字符串**，`row.mtime_ms === entry.mtimeMs` 永远 false，
表现是每遍都全量重算指纹（第二遍 220 s，比第一遍还慢）。统一转 Number 后降到 11.5 s。

测试 477 全过（新增 4 个身份用例，其中一个专门记录「检测不到」的边界）。

## 0.27.0 — 2026-10-29

**`lib find` 也搜路径，结果带位置**

认领来的文件标题常常只是 `01`、`138993133_p0`，只搜 `assets` 一个都搜不到。

- `findAssets` 增加 `exists(files.rel_path like ?)` 分支，标题/歌手/专辑/平台 id/路径一起搜
- 结果多一个 `rel_path` 字段（优先 present 的那条），`--table` 视图里是「位置」列
- **没有把路径塞进 title**：路径是「它在哪」，标题是「它是什么」，存两份早晚不一致

测试 472 全过（新增 4 个 find 用例：按路径命中、标题仍有效、多副本只回一条、无命中不报错）。

## 0.26.0 — 2026-10-29

**`db query`：自定义 SQL，默认只读**

- `astra db query "<sql>" [--limit N] [--param 值 ...] [--write]`
- **默认只允许 select / with / explain / pragma / show**，update/delete/drop 一律拒绝并提示加 `--write`
  （手滑跑一句 delete 比跑不出结果严重得多）
- select 没写 limit 时自动补 `--limit`（默认 100，上限 1000），打满时返回 `truncated: true`
- `--param a --param b` 按顺序绑定 `?`，PG 的 `$1` 由适配层转换
- 返回 `columns / rowCount / rows / durationMs`，加 `--table` 有人读的表格视图

测试 468 全过（新增 5 个 query 用例：只读判定、写拦截、自动 limit、位置参数、注释开头）。

## 0.25.0 — 2026-10-29

**`lib adopt`：把盘上已有的媒体认领进资产库（视频库 297 GB 不再是孤儿）**

bili 视频目录 446 个文件 / 297 GB 之前全是「孤儿」——库里有记录才算资产，孤儿永远查不到。

- `astra lib adopt [--root 标签] [--kind video,audio,image] [--limit N] [--dry-run]`
- **身份规则**（关键）：
  - 同名 `.nfo` 里有 BV 号 → `bili:<BV>_p1`，标题和 UP 从 nfo 读
  - 没有平台 id → `local:<内容指纹>`。**用指纹不用路径** —— 路径一变身份就断，
    指纹让「挪了位置」还是同一部片子（代价：重新压制的会被当成新资产）
- 只建记录、不动文件；`--dry-run` 先看规模；重复跑幂等（已认领的跳过）
- sidecar（`.nfo/.jpg/.ass`）不会被当成资产

测试 461 全过（新增 5 个 adopt 用例）。

## 0.24.0 — 2026-10-29

**切到 PostgreSQL：`db use` 持久化连接串 + 两个只有真库才暴露的 bug**

- `astra db use <连接串>` / `astra db use --sqlite`
  - 连接串写进 `<ASTRA_HOME>/db-url`（600），优先级：环境变量 > 文件 > 本机 SQLite
  - 为什么要文件：`ASTRA_DB_URL` 只活在进程环境里，cron 拿不到，改它还得重启网关
  - `db use` 会先 ping，连不上就不写，避免把 CLI 切到坏库
- 修 **PG 导入后 events 主键冲突**：`bigserial` 不会因为「显式插入 id」自动前进，
  导入完第一次写事件就撞 `events_pkey`。`db import` 现在会 `setval` 重置序列
- 修 **图片库的 jpg 被当附属文件跳过**：之前一律跳过图片扩展名，导致 pixiv 资产
  永远匹配不上、被误标 missing。现在按「这个 root 里有没有图片类资产」决定是否跳过
- 线上已切 PG：310 assets / 310 files / 13.11 GB，`lib scan` 0.5 秒跑完 1655 个文件

测试 456 全过（新增 1 个图片库用例）。

## 0.23.1 — 2026-10-29

**修 `lib verify` 全线误报：回填的 sha256 根本不是文件哈希**

线上抽样 21 条，**21 条全部 mismatched**。根因：`0002` 回填时把 `tracks.audio_sha256`
抄进了 `files.sha256`，但那是**下载源流**的哈希 —— 落盘时会写标签、嵌封面，文件内容早就变了。

- 迁移 `0003`：清空 `files.sha256`（不可信的值留着比空着更危险）
- `mirrorFile` / `mirrorTrack` 不再把源流哈希写进 `files.sha256`，交给 `lib verify` 实测
- `lib verify` 的 `filled` 语义不变：第一次跑会把真值补上，之后才是真校验

教训：**「下载时记的哈希」和「文件的哈希」不是一回事**，前者只能用来判断源有没有变。

## 0.23.0 — 2026-10-29

**`lib verify` 抽样校验 + `lib dupes` 重复报告 + 并发打开库的竞态修复**

- `astra lib verify [--sample N] [--root 标签] [--max-mb 512]`
  - 算整文件 sha256，能发现 scan 发现不了的「同大小文件被替换」
  - 库里没有 sha256 的顺带补上（结果里的 `filled`）
  - 超过 `--max-mb` 的文件默认跳过，避免抽样校验被几 GB 的视频拖住
- `astra lib dupes [--limit N]`
  - 按整文件 sha256 分组（没有的退回快速指纹，结果里带 key 类型说明可信度）
  - **只报告不删**，`wastedBytes` 给出可回收空间
- 修 `pragma journal_mode = wal` 的并发竞态：两个进程同时打开**新库**时后到的会拿到
  `database is locked`（实测 3 次挂 1 次）。现在重试 20 × 50ms，仍失败就只设 `foreign_keys`，
  不让 CLI 整体起不来。`core/db.ts` 和 `core/db/sqlite.ts` 都改了

测试 455 全过（新增 4 个 verify/dupes 用例）。

## 0.22.0 — 2026-10-29

**bili / pixiv 落盘也写进资产库 + `lib root auto`**

之前只有 `music` 会影子写入，视频和图片在资产库里是空白。

- `mirrorFile()`：通用落盘登记（音乐/视频/图片共用），按 root 前缀算相对路径，
  找不到匹配 root 就返回 false 而不是报错
- `bili downloadPage`：下载成功后登记 `bili:<BV号>_p<分P>`，`kind` 区分 video/audio，
  `meta` 带 bvid/page/cid/part/画质
- `pixiv pull`：每张图登记 `pixiv:<作品id>_p<页码>`，`meta` 带 illustId/page/userId/quality
- `astra lib root auto`：按 astra 自己的配置（music.dir / bili.dir / pixiv.dir / comic.dir /
  pixiv.sensitive-dir）批量注册存储根；**已被现有 root 覆盖的路径会跳过**，
  避免两个 root 圈同一片文件

测试 451 全过（新增 2 个 mirror 用例）。

## 0.21.0 — 2026-10-29

**资产库落地：`tracks` 回填 + `astra lib` 命令 + 移动自动纠回**

接 0.20.0 的底座，这一版让「文件挪了位置」不再是问题。

- 迁移 `0002`：`tracks` 回填到 `assets` + `files`，位置拆成 `root_id + rel_path`
  - 回填写在迁移的 `after` 钩子里而不是纯 SQL：新库没有 `tracks` 表，纯 SQL 会 `no such table`
  - `tracks` 表**不动**，下载继续双写，老命令零改动
- `astra lib root add|list|rm`：存储根管理；还有 file 引用时拒绝删除
- `astra lib scan`：按「size + 前 1MB sha1」认领文件
  - 路径变了 → 改 `rel_path` 并记 `moved` 事件
  - 扫不到 → 标 `missing`（**不删记录**）
  - 盘上有库里没有 → 记孤儿数量，不建 asset
  - 性能：先按路径判定、再按 size 剪枝，只对「size 撞上但路径变了」的文件读内容
    实测 846 个文件稳态 **0.2–3 秒**（首次需为老数据补指纹，约 90 秒）
- `astra lib find|where|events|stats`：搜索、位置（含 missing 副本）、变更历史、概览
- `music` 落盘后**影子写入**资产库（`void` 调用，资产库出错不影响下载）
- 迁移引擎新增 `after` 钩子（同一事务内做数据搬迁）

测试 449 全过（新增 6 个 lib 用例）。

## 0.20.0 — 2026-10-29

**新增数据库适配层 + `astra db` 运维命令（PostgreSQL / SQLite）**

起因：曲库把位置存成绝对路径（`tracks.file_path`），文件一挪就失真；而且只有 SQLite，
多进程并发写、跨机器访问、模糊搜索都受限。这一版先把**底座**做出来，业务表迁移下一版做。

- `src/core/db/adapter.ts`：方言接口（占位符转换 / DDL 类型 / upsert 子句 / 标识符引用），
  `?` → `$n` 的转换会跳过字符串字面量、引号标识符和注释（有单测）
- `src/core/db/sqlite.ts`：`node:sqlite`，零依赖，事务用 `begin immediate` + 嵌套 savepoint
- `src/core/db/pg.ts`：`pg`（纯 JS，能进 esbuild 单文件包），事务 + `pg_advisory_lock` 防并发迁移
- `src/core/db/migrations.ts`：`schema_migrations` 表 + checksum 校验（历史迁移被改就报错）+
  按方言分开的 SQL；迁移不自动执行，只提示
- 迁移 `0001_assets_files`：`roots` / `assets` / `files` / `events` —— **身份与位置分离**，
  位置存 `root_id + rel_path`，换挂载点只改一行
- 命令：`db ping` / `status` / `migrate [--dry-run]` / `backup [--logical]` / `export` /
  `import [--truncate]` / `restore` / `doctor` / `url`
- **逻辑导出（JSON）是跨方言迁移通道**：SQLite → PostgreSQL 实测通过
- `restore` 和 `import --truncate` 走二次确认令牌，不会一句话就把库覆盖掉
- PG 原生备份依赖本机 `pg_dump`（镜像里没有），缺了会明确提示改用 `--logical`
- 连接串由 `ASTRA_DB_URL` 决定，不设则用本机 SQLite，CLI 开箱行为不变

测试 442 全过（新增 7 个），单文件包 8.9 MB。

## 0.19.2 — 2026-10-29

**修 `comic get` 落盘到 NAS 时整本失败（EXDEV）**

- `descrambleToFile()` 用 `rename` 把临时文件搬到最终路径，但临时目录在容器根分区、
  落盘目录通常是 NAS 挂载点，跨文件系统 rename 直接抛
  `EXDEV: cross-device link not permitted` —— 每页都在第 3 页左右整本失败。
- 现在 `EXDEV` 退回「复制 + 删源」。**只要 `comic.dir` 指向挂载盘就必然踩到**，
  而指向 NAS 正是这个功能的正常用法。

## 0.19.1 — 2026-10-29

**comic search 可按标签、作者、作品、角色搜**

- 新增 `--scope site|work|author|tag|actor`，默认 `site`（原来的站内全文）
- `tag` 对的是 `info` 里的站内标签，不再拿关键词去撞标题


## 0.19.0 — 2026-10-29

**新增 `comic` 域：纯 TS 漫画下载（不依赖本机其它容器）**

- 命令：`comic get` / `info` / `search` / `doctor`
- 移动端 API：token、AES-256-ECB 解密、域名刷新、cookies、章节与图片 CDN
- 图片竖条解混淆用 ffmpeg（与 B 站共用），不引入 sharp 等原生依赖。裁切前先转 `rgb24` 并无损写出，避免 YUV 抽样在接缝留亮线
- 配置：`comic.dir` / `comic.template` / `comic.concurrency`；环境变量 `ASTRA_COMIC_DIR`
- Hermes skill：`skills/comic/SKILL.md`

## 0.19.1 — 2026-10-29

**pixiv：敏感作品按分级分流到独立目录（+ help 说明）**

- 新增 `pixiv.sensitive-dir`：配上之后，`xRestrict>0` 或 `sl>=4` 的作品落到该根目录，
  其余仍落 `pixiv.dir`。判定口径与「能不能发到普通群」完全一致，避免两套标准。
- `--out` 显式指定时优先，不再分流（用户已经指明了目的地）。
- 生效范围：`pull` / `user --pull` / `sub run` 三条下载路径。
- `astra help pixiv pull` 补上分流说明——0.19.0 之前功能藏起来了。
- 新增 `tests/pixiv-sensitive-dir.test.ts`（429 全过）。

## 0.18.11 — 2026-10-29

**pixiv rank 支持 R-18 日榜/周榜；顺手修 `original` 榜**

- 新增 `--mode daily_r18` / `--mode weekly_r18`。实测 pixiv 只有这两个 R-18 榜，
  `monthly_r18` / `male_r18` / `female_r18` / `rookie_r18` 在 `ranking.php` 上全是 404。
- R-18 榜**需要 cookie**：匿名请求直接 403。现在会给出可读提示，而不是原始 HTTP 错误。
- 修 `--mode original`：`content=illust` 会 404，必须 `content=all`。之前这个榜一直是坏的。

## 0.18.10 — 2026-10-29

**pixiv search / top 支持按 sl 等级筛选**

- `--sl 2` / `--sl 2,4` 精确选等级，`--min-sl` / `--max-sl` 取闭区间，可组合（交集）。
  等级：`2` 一般（匿名可见）/ `4` 轻度 / `6` 敏感。
- **为什么是本地过滤**：pixiv 搜索接口不接受 `sl` 参数（实测 `&sl=4` 被忽略，
  返回的 sl 集合不变）；唯一有效的服务端粗筛是 `mode=r18`（只出 sl=6）。
  好在搜索结果每条自带 `sl`，所以本地过滤不增加任何请求。
- `search` 带 `--sl` 时和 `--type` 一样会自动多翻几页凑够 `--limit`。
- `top` 的输出多了 `sl` / `xRestrict` 两个字段，表格也多一列。
- 新增 `tests/pixiv-sl-filter.test.ts`（6 例，424 全过）。

## 0.18.9 — 2026-10-29

**pixiv info 增加 `sl`（安全等级）**

- `sl` 决定作品能不能发到普通群：`2` 一般 / `4` 轻度 / `6` 有性表现。
  匿名访客连缩略图都拿不到 `sl>=4` 的作品（这是「匿名拿不到 urls」的真正原因）。
- 之前只有 `xRestrict`（R-18 开关），分不出 `sl=4` 和 `sl=6`，做内容分流时判断不了。

## 0.18.8 — 2026-10-29

**pixiv：R-18 放行改成配置项**

- 新增 `pixiv.r18`（默认 `false`）：设为 `true` 后 `pull` / `user --pull` / `sub run` / `top`
  都不再跳过 `xRestrict != 0` 的作品。命令行 `--r18` 仍然有效，两者取并集。
- 之前只有命令行开关，定时任务没法继承，等于每次都得在脚本里硬塞 `--r18`。

## 0.18.7 — 2026-10-29

**pixiv：带 cookie 时改走 curl 子进程（绕开 Cloudflare 指纹判定）**

- 根因：Cloudflare 按 TLS/HTTP 指纹认客户端。**同一个 cookie**，Node 的 undici 请求
  `www.pixiv.net` 回 403，`curl` 回 200（2026-10-28 实测，当天日报 50 张只下到 16 张、
  34 条 403 就是它造成的）。
- 新增 `pixiv.transport` 配置：`auto`（默认，有 cookie 用 curl、匿名用 fetch）/ `fetch` / `curl`。
- `curlArgs()` 纯函数 + `pickTransport()`；curl 走 `-sS --compressed`，UA / Referer / Cookie /
  `-x <proxy>` 由 `core/proxy.ts` 的 `shouldProxy()` 决定，与 fetch 通道同一套代理规则。
- 效果：astra 终于能带 cookie 干活——`sl=4`/`sl=6` 的作品（匿名拿不到 `urls.original`）现在能正常取。
  日报里那 14 个「astra 失败 → python 兜底」也可以省掉（兜底先留着当保险）。
- 新增 `tests/pixiv-curl-transport.test.ts`（5 例，418 全过）。

## 0.18.6 — 2026-10-28

**bili 新增两条命令：`dyn`（图文动态）与 `album`（相簿）**

- 之前 `bili` 只能拿视频（get / info / space / collection / bulk / audio / subscribe），
  图文动态和官方海报拿不到。补两条：
  - `astra bili dyn <UP|mid:xxx> [--limit 20] [--images] [--out 目录]`
  - `astra bili album <UP|mid:xxx> [--limit 40] [--images] [--out 目录]`
- **两个接口的可靠性差一个量级，所以拆成两条命令**：
  - 相簿 `/x/dynamic/feed/draw/doc_list`：免签名免登录，实测无风控，给**完整图集**
    （官方号实测 1920×1080、1080×2853 竖版海报）。
  - 动态 `/x/polymer/web-dynamic/v1/opus/feed/space`：要 `buvid3/buvid4` + wbi 签名，
    给**正文 + 一张封面图**，**不返回发布时间**（`pub_time` 恒空，`opus/detail` 又被 -352 挡），
    所以 `date` 为 null、存图名是 `undated_<opusId>_<n>`。
- **踩到的坑（值得记）**：网页版动态接口 `/x/polymer/web-dynamic/v1/feed/space`
  在 Node 的 fetch 下**恒返回 `code:0` + 空 items**，同样参数用 Python 请求能拿到 12 条 ——
  按客户端指纹做的软拦截。加 `origin` / `accept-language` 不但没用，反而升级成 `-412`。
  换 `opus/feed/space` 后 Node 下一次 20 条正常。所以命令走 opus 入口。
- 频率风控的另一半：取完 wbi key 立刻请求会被挡，隔 1.5 秒以上才稳；每次重试换新 buvid + wbi key。
- `--images` 落盘 `<前缀><日期|undated>_<id>_<序号>.<ext>`，< 20KB 的图标自动跳过。
- 无新增测试（纯网络 IO）；`npm test` 413 个全过，typecheck 干净。

## 0.18.5 — 2026-10-27

**bili 音频：标题里没有《》时，TIT2 用干净的文件名**

- 0.18.4 只处理了「歌名 + 版本标记」的撞名。另一类没管：B 站标题里**根本没有《书名号》**时，
  `songTitleOf()` 只能退回整条标题，于是播放器里显示成
  `【补档】东雪莲の兔子洞（全年龄版）/AI東 雪蓮`、`「カサネテク」（千层套路）/AI東 雪蓮`
  这种带 UP 名后缀、装饰引号的原始标题（实测 28 个）。
- `tagTitleFor()` 增加第一条规则：**文件名比歌名更短就用文件名**。落盘时的文件名本来就是干净的
  （`东雪莲の兔子洞（全年龄版）`），比整条标题短得多；文件名更长时（87 字那种）仍然保持歌名。
- 新增 2 个测试（413 全过）。

## 0.18.4 — 2026-10-27

**bili 音频：TIT2 撞名时带上版本标记**

- 根因：`songTitleOf()` 取标题里最后一个《》，把版本标记丢了。库里实测 **19 组 / 39 个文件
  「不同 bvid、同名 TIT2」**（`清姬` vs `清姬（DJ）`、`苦茶子` vs `苦茶子（日语填词）`…），
  播放器里显示成两条一模一样的记录，看着像重复下载。
- 新增 `tagTitleFor()`：文件名以歌名开头、后面只跟 ≤14 字的括号修饰时，TIT2 用文件名；
  否则保持歌名。用户手工削过的短名（不以歌名开头）不受影响。
- 新增 `tests/bili-tag-title.test.ts`（6 例）。

## 0.18.3 — 2026-10-27

**bili 视频：把溯源标签写进容器（对齐音频侧）**

- **视频侧以前一条标签都不写**（只有 B 站原片里的 `Packed by Bilibili XCoder`），
  认文件只能靠文件名 —— 改一次 `bili.video-template` 就全对不上，跟音频 0.18.2 修的
  「整批重下」是同一个病。现在 `mux` 里顺带写：`title` / `artist`(UP 主) / `album`(视频标题) /
  `date`(投稿日) / `comment`(视频链接) + `SOURCE` / `SOURCE_ID` / `BILIBILI_BVID` / `BILIBILI_URL`，
  键名与音频完全一致，日后按 bvid 判重/去重可以直接复用。
- **`-movflags +use_metadata_tags` 是必须的**：mp4 muxer 默认只认白名单键
  （title/artist/album/date…），`BILIBILI_BVID` 这种自定义键会被**静默丢掉** ——
  第一次实现就是这样，ffprobe 只剩 5 个标准键，加上这个 flag 才写进 `mdta`。
- **`-map_metadata -1` 先清空输入元数据**：否则 B 站那句 junk description 会被带过来，
  还会把 `major_brand` / `compatible_brands` 复制成重复的 mdta 条目
  （实测出现 `isomiso2avc1mp41;isomiso2avc1mp41iso5`）。
- 多 P 时 `title` 用分 P 名、`album` 用视频标题；分 P 名为空退回视频标题。
- 新增 `tests/bili-video-metadata.test.ts`（4 例）。实测：`bili get BV19K421a7kx` →
  ffprobe 拿到全部 10 个键，156s / h264+aac / 45MB，抽帧解码正常。

## 0.18.2 — 2026-10-27

**bili audio：按 BVID 判重，改模板不再整批重下**

- **`bili audio` 判重从「目标路径」改成「BVID」**：以前只认模板算出来的那个路径，
  用户改一次 `bili.audio-template` 老文件就全对不上，整批重下一遍。
  实测 `season:1049571`：408 个文件里 **200 个是同 BVID 重复（49%）**，码率还退化了
  （旧的 180kbps 与新下的 320kbps 并存）。现在落盘前按目录内音频标签的
  `BILIBILI_BVID` / `SOURCE_ID` 建一次索引（懒加载、只读头 512KB + 尾 128KB），
  命中即 `skipped` 并回 `existingPath`。同一合集连跑第二次实测 `downloaded: 0 / skipped: 202`
- **`ownerBvidOf` 认 `BILIBILI_BVID`**：之前只匹配 `SOURCE_ID`，而音频标签两个都写；
  只写 `BILIBILI_BVID` 的文件会被当成「别人的」，于是走消歧分支再存一份 —— 这是重复的直接来源
- **`{title}` 里的 `/` 已由 `sanitizeSegment` 处理**（本次复核确认，无需改动）：
  `打火机（…《打火机》/AI東 雪蓮` → `…《打火机》_AI東 雪蓮`。历史目录里残留的伪子目录
  是旧构建留下的，用 `fix_bili_dir.py` 迁回即可

## 0.18.1 — 2026-10-26

**pixiv：提速 + 「静默空结果」防护**

- **`pixiv top` 收藏数并发 12 → 24**：同一命令（`--pages 2`）实测 11.7s → 3.6–6.5s。
  实测 **48 会翻车**：突发之后 pixiv 返回 HTTP 200 + 空结果（`total:0`），看起来像「这个词没有作品」
- **防护静默空结果**：带 cookie 搜索全空时，自动去掉 cookie 再搜一轮；命中就返回匿名结果并标
  `cookieStale: true`。`userWorks` 同样处理（否则订阅会永远「没有新作品」，一声不响）
- **新增 `pixiv cookie check`**：用固定关键词分别带/不带 cookie 各搜一次，
  带 cookie 0 条而匿名有条 → cookie 失效；两边都是 0 → 判不了（网络/限流），不误报
- **`pixiv user --pull` 支持 `--quality regular`**：之前只有 `pixiv pull` 有，批量下原图一张 138s，
  20 张能跑 7 分钟还超时
- **`pixiv search` / `pixiv top` 输出加 `cookieStale`**

### 慢在哪（实测数据，留档）

| 环节 | 耗时 |
|---|---|
| 进程启动 | 0.18s |
| 单个 pixiv ajax 请求（走 mihomo 代理） | 0.38s（TLS 0.15 + TTFB 0.31） |
| `pixiv search`（1 次请求） | 1.1s |
| `pixiv top --pages 1`（60 候选 → 60 次详情） | 3.5s（batch=12）→ 1.8s（batch=24） |
| `pixiv pull` 原图 4000×6000 | 138s/张 |
| `pixiv pull --quality regular` | 20s/张 |

结论：慢的不是 CLI 本身，是 **`top` 的请求数 = 页数 × 60**（每个作品要单独查 `bookmarkCount`）
和 **原图下载**。前者靠并发（已到 24，再高触发限流），后者只能靠 `--quality regular`。

## 0.18.0 — 2026-10-26

**`pixiv search`：查不到自动放宽 tag 匹配 + `--type` 分类 + `relatedTags`**

- **新增回退**：精确 tag → 部分 tag（`s_tag`）→ 标题/说明（`s_tc`）→ 按 `・`/空格/斜杠拆词逐个查。
  返回里带 `matchedBy`（`tag` / `tag_partial` / `caption` / `token`）和 `matchedKeyword`，
  放宽了会明说，不静默
- **为什么需要**：pixiv 的 tag 是全词精确匹配，而角色 tag 经常不是角色全名。
  实测 `カエサル・キング`（绝区零凯撒的全名）**total=0**，真实 tag 是 `キング・シーザー`/`CaesarKing`，
  搜 `绝区零 凯撒` 有 44 条。以前这种情况只会返回空列表，不报错也不提示
- **新增 `--type all|illust|manga|ugoira`**（`search` 和 `top` 都支持）：**本地过滤**。
  pixiv ajax 的 `type` 参数实测被忽略 —— `type=illust` 和 `type=manga` 返回完全相同的数据
  （同一批 id，illustType 同时包含 0 和 1），所以只能按结果里的 `illustType` 自己筛
- **新增 `relatedTags`**：pixiv 返回的真实标签列表，找别名/同义词看这里
- **`pixiv top`** 同样走回退，且第一页解析出「真正命中的词 + 匹配模式」后，后续翻页沿用同一组，
  不会翻到第 3 页因为换回精确 tag 而断流
- **翻页不做分词回退**：`--page 2` 之后只试原词的三种匹配模式，避免换词导致页数语义错乱

## 0.17.0 — 2026-10-26

**`pixiv top`：按收藏数看热门（绕开会员的「人気順」）**

- **新增**：`pixiv top <关键词> [--pages 3] [--limit 20] [--r18]` ——
  先拉最近 N 页新作（每页 60），再逐个取 `bookmarkCount`，本地倒序输出
- **为什么这么做**：Pixiv 搜索的 `order=popular_d`（人気順）是会员功能，
  非会员调用**不会报错**，而是静默忽略、返回的仍是新着順 —— 实测 `popular_d` 与 `date_d`
  返回完全相同的 60 条。所以改成「本地按收藏数排序」，不需要会员
- **限制**：候选池仍是最近的作品（与 search 共用），老作品收藏再高也不会出现
- **`pixiv info` 增加 `bookmarks`** 字段（一次额外详情请求）

## 0.16.2 — 2026-10-26

**`pixiv pull --quality regular`：直接取 1200px**

- **新增**：`--quality regular` 直接下 1200px 版本，不再先试原图。
  实测同一个 4000×6000 作品：原图 138s → 1200px 20s。原图（默认 `original`）行为不变
- **用途**：日报、预览、缩略图这类根本用不上原图的场景

## 0.16.1 — 2026-10-26

**`pixiv pull --pages N`：多页作品只下前 N 页**

- **新增**：`pull` / `user --pull` 支持 `--pages N`，`--pages 1` 只取首图。
  日报场景实测：某个 10 页作品单独要 3 分钟，限 1 页后 17 秒
- **重构**：`pull` 命令改走 `pullWorks()`，与 `user --pull` / `sub run` 完全同一条路径

## 0.16.0 — 2026-10-26

**Pixiv：画师批量下载 + 订阅追新**

- **新增**：`pixiv user <userId> --pull` —— 直接把这个画师的作品批量下下来（`--limit/--out/--r18/--dry`）
- **新增**：`pixiv sub add <userId>` / `sub remove` / `sub list` / `sub run` ——
  订阅表存 `<ASTRA_HOME>/pixiv-subs.json`（600），只记 userId、画师名、已见过的最大作品 id
- **订阅只拉新的**：加入时把当前最新 id 记成基线，`sub run` 只处理 id 更大的作品，
  重复跑不会重复下载，没新作品时 `newWorks: 0`
- **重构**：`pull` / `user --pull` / `sub run` 共用同一套下载逻辑，行为（R-18 跳过、原图回落 1200px、
  已存在跳过、按 `<userId>/<illustId>_p<N>` 落盘）保持一致

## 0.14.0 — 2026-10-26

**新增 `astra model`：模型资产下载（Civitai / HuggingFace / 直链）**

- **新增**：`model find <关键词> [--type Checkpoint|LORA] [--limit] [--period]` —— 搜 Civitai，按下载量排序
- **新增**：`model info <modelId>` —— 版本、文件名、大小、现成的 pull 命令
- **新增**：`model pull <civitai:版本id | hf:org/repo/文件 | https://…> --out 目录 [--threads N]` ——
  分片并行下载、边下边写盘（不把大文件攒在内存里）、可续传、sha256 校验
- **新增**：`model token set/show/clear` —— Civitai token 存 `<ASTRA_HOME>/civitai.json`（600），
  只回显前后各 4 位；环境变量 `CIVITAI_TOKEN` 优先
- **为什么单独一个域**：模型目录因整合包而异，写死路径只会错，所以落点由 `--out` 指定，CLI 只管「找到 → 拉下来」

## 0.15.0 — 2026-10-26

**新增 `astra pixiv`：Pixiv 查询 + 单作品下载（走 web/ajax，不依赖 refresh-token）**

- **新增**：`pixiv info <illustId>` —— 作者、页数、尺寸、标签、是否 R-18。只读
- **新增**：`pixiv rank [--mode daily|weekly|monthly|rookie|original|male|female] [--pages N]` —— 排行榜 id 列表
- **新增**：`pixiv user <userId> [--limit N]` —— 画师作品 id 列表（插画 + 漫画，新的在前）
- **新增**：`pixiv search <关键词> [--page N]` —— 按时间倒序搜作品
- **新增**：`pixiv pull <illustId> [--out 目录] [--r18] [--dry]` —— 下载单作品全部页。
  落盘 `<目录>/<userId>/<illustId>_p<N>.<ext>`（只存不可变标识，不建系列目录）；
  原图优先、失败回落 1200px；已存在跳过；R-18 默认跳过
- **新增**：`pixiv cookie set/show/clear` —— cookie 可选，只在看登录可见内容时需要；
  存 `<ASTRA_HOME>/pixiv-cookie.txt`（600），只回显有没有 `PHPSESSID`
- **新增配置**：`pixiv.dir`（留空则 `pull` 必须给 `--out`，不瞎写默认路径）
- **为什么走 ajax 而不是 App API**：App API 要 refresh-token，30 秒窗口的 OAuth 在聊天里基本拿不到；
  web/ajax 匿名就能查作品/画师/排行/搜索，原图在 `i.pximg.net` 上带 `Referer` 即可直下（2026-10 实测）
- **注意（部署）**：容器直连 pixiv.net 超时，需要把 `pixiv.net,pximg.net` 加进 `proxy.include`
- **修（多页）**：换页号要匹配 `_p<N>` 后跟 `.` 或 `_`，否则 `_p0_master1200.jpg` 这类 1200px 地址换不掉
  （单测覆盖，没修的话多页作品每一页都会下成 p0）

## 0.13.0 — 2026-10-23

**原生挂时长：`astra steam login` + `astra steam idle`，不再依赖 ASF 容器**

- **新增**：`steam login` 扫码登录（steam-session，SteamClient 平台）。二维码 PNG 落到
  `<ASTRA_HOME>/steam-qr.png` 并返回路径 + 原始 URL；命令只等二维码生成就返回，
  扫码结果用 `steam login status` 跟。只存 refreshToken（600），**不存密码**。
  二维码默认 10 分钟有效（`--timeout` 可调），登录成功时顺手把 SteamID64 存下来
- **新增**：`steam login --user <账号> --password-stdin` —— 账号密码登录的兜底路径。
  密码从**终端**读（不回显、不进 argv、不进 shell 历史、不落盘），需要 Steam Guard 时
  同一窗口按提示输验证码；成功后同样只存 refreshToken
- **新增**：`steam idle start <游戏...>` 起一个分离进程常驻，登录 CM → 在线 →
  `gamesPlayed([appid])`，掉线 `autoRelogin` 自动重连并记 `reconnects`。
  命令会等「真的上线」再返回（`--wait`，默认 30s）。`steam idle status` 读状态文件
  （进程没了但状态还是 online → 报 `interrupted`），`steam idle stop` SIGTERM 收尾
- **新增**：`steam library`（GetOwnedGames）按名字解析 AppID；纯数字当 AppID 直接挂；
  名字匹配到多个**报错并列候选**，不猜。单账号最多 32 个游戏（Steam 限制）
- **改（构建）**：单文件 bundle 现在能吃下 `steam-user`。它留了两个坑，都在 `scripts/build.mjs` 里处理：
  ① `@doctormckay/stdlib` 在函数体里动态 `require('crypto')` → ESM 产物没有 require，
  banner 里用 `createRequire` 补一个；② `@doctormckay/steam-crypto` 按 `__dirname` 读
  `system.pem` → 用 esbuild 插件把这个 pem 内联成字符串。产物 8.6 MB，仍是单文件
- **说明**：挂时长是**客户端会话**，同一账号在别处登录会把这边踢掉（ASF 也一样），
  所以和 ASF 不能同时用；ASF 容器已停，配置保留，`docker start asf` 可随时回来
- **不做**：挂卡（ASF 的核心逻辑，本轮明确不做）

## 0.12.25 — 2026-10-23

**修并发迁移炸库（`duplicate column name`），并让代理配置可临时覆盖**

- **修（严重，会直接失败）**：两个 astra 进程同时在一个新库上启动时，第二个必炸
  `INTERNAL: duplicate column name: channels`。实测 `music get album:… & bili get … &`
  并行就复现。根因是版本号在事务**外**读：两边都读到旧版本，第二个拿到写锁后照样执行
  同一条 `alter table … add column`。现在整个迁移序列放进一个 `begin immediate`，
  并在拿到写锁后**重读** `user_version`，第二个进程直接跳过。
  新增 `tests/db-migrate-concurrent.test.ts`（4 个进程同时迁移），拿掉修复即红
- **修**：`proxy.include` / `proxy.exclude` 支持环境变量覆盖
  （`ASTRA_PROXY_INCLUDE` / `ASTRA_PROXY_EXCLUDE`）。原先只能读配置，
  机器上配了 include（例如只让 steam 走代理）时，代理相关用例会永远绿不了 ——
  `tests/proxy-transport.test.ts` 现在显式清空这两个变量，用例不再依赖本机配置

## 0.12.24 — 2026-10-22

**文件不可变：默认永不移动已落盘的文件**

- **改（P4#6 最终形态）**：0.12.23 仍会在"精选→原专辑"时删旧文件。现在**默认一律不移动** ——
  只有显式 `music get <专辑> --reassign` 才归位。理由：`tracks.file_path` 是**事实**不是缓存，
  用户可能已按它整理、备份、建过播放列表；为一个推测出来的偏好去改，是在拿他的数据赌
- 重复曲目一律 `skipped` 并返回 `duplicateOf: { album, albumYear, path, reassignable }` ——
  调用方能据此解释"这张专辑为什么少一首"，而不是以为下载失败了
- **修（严重）**：`album_year` 存成了 `55399` 这种离谱值 —— `track.publishTime` 是**秒**、
  `album.publishTime` 是**毫秒**，混着用还都乘 1000。年份正是判归属第一判据，错了就全错
- **修**：`albumTypeRank` 只认 `录音室版` / `精选集` 这些**想象的标签**。实测网易云
  `type` 几乎永远是 `"专辑"`（`沈香学(2023)` 和 `2026 Special Edition(2026)` 都是），
  判据实际只能靠年份。改为认得 `专辑`，并把年份提为主要判据
- 端到端验证：下完精选集后原专辑仍是 13 首、`残機` 仍在 `沈香学/` 下

## 0.12.23 — 2026-10-22

**修归位时的真丢歌（P4#6），统一 job_started 结构（P4#7）**

- **修（严重，0.12.22 的回归）**：归位时**先删旧文件再下载新的**。中间任何失败
  （网络断、磁盘满、Ctrl-C）都会让文件真的没了 —— 实测丢了 2 首，只能重下整张专辑补回。
  现在改成**先下好、确认落盘、再清理旧位置**；清理失败只给 warning，不影响结果
- **收紧归位方向**：只允许"精选/合辑/现场 → 录音室原专辑"这一个方向动文件。
  反方向（把原专辑的歌搬进精选集）会把用户整理好的目录打乱，
  实测调用方从目录看到"新专辑里有、旧专辑没了"，误判成重复副本删掉，原文件彻底丢失
- 判据要求"两端信息都在"才动：年份缺失、类型未知、同年 → 一律不动。
  在不确定时搬别人的文件，代价远大于"这首歌暂时待在精选集里"
- 库里新增 `album_type`，判"是不是二手专辑"才有依据（只看年份不够：
  同年出的重混版不该把原版挤走）
- **修（P4#7）**：`music subscribe add` / `bili subscribe run` 的返回补上
  `data.job.id`（与其它起任务的命令一致），旧字段 `jobId` 保留
- help 的 conventions 写清：起任务的命令统一看 `data.job.id`，
  等待用 `astra job <id> --wait <秒>`

## 0.12.22 — 2026-10-22

**同曲多专辑按固定优先级归属，不再由下载顺序决定（P4#5）**

- **修（P4#5）**：并行下 Michael Jackson 的 5 张专辑时，全局去重让**先下完的那张**占住重复曲目。
  结果 HIStory(1995 精选集) 抢到了 Billie Jean / Man In the Mirror，
  Thriller(1982) / Bad(1987) 把这几首判成 skipped —— 播放器里点开 Thriller
  缺了最招牌的歌，用户看到的是"专辑不完整"，不是"重复被去掉了"
- 现在按**与下载顺序无关**的固定优先级归属：发行年份最早 → 录音室 > EP > 未知 >
  精选/合辑/现场/原声 > Remix → tracknumber 靠前
- 已有那份属于"更差的专辑"时，这一轮会把它**搬**到原专辑（删旧记录与文件后重下），
  并记 `music.reassign` 进度事件
- 分不出来时**保持现状**（不因顺序翻转）—— 这是保证"与顺序无关"的底线，
  有专门的对称性测试钉住
- 库里新增 `album_id` / `album_year`，判归属不用每次再查专辑接口
- 专辑类型（`录音室版` / `精选集`…）网易云接口一直有，之前没解析
- **修（4f）**：doctor 的 audio-template 示例写成 `示例分P`，会让人以为音频模板里有
  `{part}`。改用带《》的示例标题，音频那条展开成 `示例歌名`；视频模板给两个分 P，
  `{part}` 才看得出效果

## 0.12.21 — 2026-10-22

**入口层体验（P3 4a–4e）：`astra bili --help` 不再报未知命令**

- **修（4a）**：`astra bili` / `astra bili --help` / `astra bili -h` 三者都等价于
  `astra help bili`。之前只有 `astra help bili` 能用 —— 那个写法没人猜得到，
  清单说是"唯一真正卡住使用者的地方"。未知子命令（`astra bili foo`）的 hint
  也改为提示该组子命令，不再是全局顶层清单
- **新增（4b）**：`bili.video-template` 作为正式名，`bili.template` 保留为别名，
  读写互通（写老名会同时写新名，老版本 astra 回退时不丢配置）
- **新增（4c）**：`doctor` 增加 `bili.paths` —— 把两套模板**展开成示例路径**。
  之前改完 `bili.audio-dir` / `--to bili` 只能真下一个文件才知道落点对不对，
  `--to bili` 用错模板那次就是这么漏过去的
- **新增（4d）**：`astra help bili` 里加分流说明（单条 get / 一批 bulk / 整个 UP 用 audio）
- **新增（4e）**：`--table` 给人看的表格视图，作用于 `jobs` / `music have` /
  `music subscribe list` / `bili subscribe list` / `bili audio`。
  **默认仍是 JSON，且 `table` 不进 `data`** —— 不加开关时输出与以前完全一致
- 表格按**字符显示宽度**排版（中文占两格）；分隔线用 ASCII `-`，
  用 `─` 的话按列宽重复会变成两倍宽

## 0.12.20 — 2026-10-22

**修伴生文件命名：替换扩展名，不是追加**

- **修**：产出的是 `暗香.mp3.jpg` / `暗香.mp3.Metadata.nfo`，而 Emby / Jellyfin / Kodi
  的规则是 `<stem>.<ext>`（同目录同名、不同扩展名）—— `暗香.mp3.jpg` 不会被当成
  `暗香.mp3` 的封面，是个孤儿文件，刮削器根本不看。现在产出 `暗香.jpg` / `暗香.Metadata.nfo`
- 这条错在我：代码和注释都写着"扩展名追加，不是替换"，**注释写得太肯定，反而掩盖了错误**。
  实测被 Hermes 抓出来
- 测试：新增隔离 —— 有几个用例会调 `setConfig`，之前没设 `ASTRA_HOME`
  会写进真实的 `~/.astra/config.json`，污染过一次（`bili.audio-dir` 被写成 `/m/bili-audio`，
  之后所有落盘断言全挂）
- `bili audio` 的并发参数保持默认 4 不变：实测 20 首 4分58秒（15s/首），
  比串行 9.4s/首还慢 —— 瓶颈是单文件带宽（0.6MB/s），不是并发度。
  这条不是缺陷，加并发解决不了

## 0.12.19 — 2026-10-22

**新增 `bili audio` 批量转音乐库；`bili.audio-dir`；专辑名可指定**

- **新增 `bili audio <mid|合集|season:...>`**：一条命令把一个 UP 整体转成音乐库。
  之前是外部循环调 `bili get`，还得临时改 `ASTRA_MUSIC_DIR`、事后数文件对账、写补下脚本
- 先报数再下载：`投稿 322 / 排除 3 / 待下 319`；`--dry` 只看计划
- **增量**：已存在（同 bvid）跳过 —— 连跑两次第二次 `downloaded: 0, skipped: N`
- 返回 `downloaded / skipped / failed / renamed / missing`，能直接对账
- `--exclude <正则>` 过滤非内容投稿；**正则写错会抛错**，不会静默排除全部
- **新增 `bili.audio-dir`**：B 站音频独立根目录，留空则同 `ASTRA_MUSIC_DIR`
- **修**：`--to bili` 套的是视频模板（`{title}/{page:02}`），音频被塞进子目录。
  模板与根目录是两件事，现在音频一律用 `bili.audio-template`
- **修**：`--sidecar` 对 `--audio-only` 无效。显式要了就生成，不替用户判断"音频不需要"
- **新增 `--album` / 订阅的 `--audio-album`**：指定 TALB。默认仍是 UP 名
- `bili get --concurrency`：多分 P 时并行（单 P 无收益，仍走直路）

## 0.12.18 — 2026-10-22

**修批量下载同名文件静默覆盖（P0#2e）—— 322 首丢 39 首**

- **修（严重）**：落盘前不检查目标路径是否已存在，`rename` 直接覆盖。
  `{title}` 抽出来的歌名会重复（水星记 ×4、原神 ×6…），
  实测 319 首只落地 280 首，**丢了 39 首**，而且 `failed: 0`、没有任何警告
- 现在同名时自动消歧，优先级：分 P 名 `（纯享版）` → bvid `（BV1xxx）` → 序号 `（2）`。
  **同一个 bvid 重复下载不算冲突**，覆盖自己是预期行为
- 返回里加 `renamed: [{ bvid, page, from, to }]`，并给一句 warning；
  单个文件的 `renamedFrom` 也在 `results` 里
- 判断"这个文件是谁的"：先看文件名里的 `（BVxxx）`，再看标签里的 `SOURCE_ID`
  （两者都是我们写进去的明文）。**都读不出就当别人的** —— 多留一个带后缀的文件
  只是丑，覆盖掉别人的文件是丢数据
- 新增 8 条测试，两个方向都验过"撤掉会变红"

## 0.12.17 — 2026-10-22

**修 `--rescan-pages` 触发全量重下；B 站音频专用模板；TIT2 取歌名**

- **修（严重，0.12.16 的回归）**：`--rescan-pages` 会清空该订阅的全部分 P 记录，
  而 0.12.16 把"无记录"当成"一页都没下过" —— 于是 201 个视频全被判未下载，
  触发 **209 项全量重下**（实测跑掉 311MB 后被取消）。一个几百 GB 的合集可能直接打满磁盘
- 现在 `--rescan-pages` 移到 `run` 上，语义改成**只读核对**：拿历史下载记录
  （`job_items` 里 status 为 downloaded/skipped 的项）当判据，**只补缺的分 P**。
  实测线上 `BV1GEn26uEDT` 的历史只有 `#1`，核对后只排出 P2 一项
- 为什么判据用历史记录而不是磁盘：路径取决于**下载当时**的模板配置。
  模板改过一次（`{uploader}/{title}/` → `Bilibili/{uploader}/`），
  按现模板算老文件位置全对不上，核对就变成"全都没下" → 又回到全量重下
- **新增** `bili.audio-template`：B 站音频专用落盘模板。留空仍用 `music.template`。
  `music.template` 把视频标题当专辑名，于是一个视频一个目录 —— 订阅一开就是 201 个子目录
- **修（P0#2c）**：音频的 `TIT2` 原来取分 P 名（「绿色」），而歌名在视频标题的《》里。
  改为取**最后一个《》**的内容（前面常是副标题），没有《》时退回分 P 名
- 新增 6 条测试，三条核心防线验过"撤掉会变红"

## 0.12.16 — 2026-10-22

**修 `--rescan-pages` 补不回存量分 P（P0#1b）**

- **修**：0.12.15 的"分 P 求差"有两个洞，合起来让存量视频永远补不齐：
  1. `run` 只给"`seen_pages` 里已有记录的" bvid 查分 P —— 而 `--rescan-pages`
     做的正是清空记录，于是清空后**一个都不查**
  2. `planPages` 把"记录缺失"当成"已下全部"，于是查到空 pages 就直接跳过
- 改成 **A 方案：差集严格按「视频 × 分 P」算** —— `seenPages[bvid]` 里没有某个 P 就下它。
  没有特殊路径，`--rescan-pages` 退化为"清空记录"的辅助命令（下次 run 自然全部重算）
- `run` 现在对合集里**每个** bvid 都查分 P（201 个视频几次请求，几秒钟）。
  这个代价换掉的是"漏内容且永远补不上"
- 顺带解决：手动删掉某个分 P 后，订阅会自己补回来
- 用 NAS 上的真实数据库 + 真实 API 验过：`BV1GEn26uEDT`（P1 绿色 / P2 纯享版）
  现在算出 2 个任务，而线上它的 `seen_pages` 确实是空数组 `[]`

## 0.12.15 — 2026-10-22

**订阅能下全部分 P、能只下音频；视频可生成 nfo / 封面 / 弹幕**

- **修（P0）**：订阅只下第 1 个分 P。实测 `BV1GEn26uEDT`（P1「绿色」+ P2「纯享版」）
  任务成功、`failed: 0`，但只落了 P1。现在默认下**全部分 P**（`--pages all`），
  只想要 P1 用 `--pages first`，此时返回里给 `partial: true`
- **修（P0，更根本的）**：基线只记 bvid，所以"视频后来补了一个分 P"永远发现不了 ——
  `BV1GEn26uEDT` 已经在基线里，光改默认值它的 P2 也补不上。
  基线升到 **bvid + 已下分 P 集合**（`seen_pages`），任何一次运行都能发现缺的 P；
  存量数据用 `bili subscribe run --rescan-pages` 重新核对
- **新增（P0）**：订阅支持 `--audio-only`。音频落**音乐库**
  （`ASTRA_MUSIC_DIR` + `music.template`），带完整标签
- **改**：`bili get --audio-only` 也**默认落音乐库**（原先落 `bili.dir`）。
  同一批音频不该有两套命名规则；要按视频模板归档用 `--to bili`
- **新增（P2）**：`bili.sidecar` 配置（`nfo` / `cover` / `danmaku` / `all`，默认空），
  或命令行 `--sidecar`。生成 `.Metadata.nfo` / `.jpg` / `.Danmaku.ass`，
  Emby / Jellyfin 自动刮削。命名是**扩展名追加**（`a.mp4` → `a.mp4.Metadata.nfo`），
  替换扩展名播放器就认不出是同一条
- `bili get` 多 P 只下一部分时返回 `partial: true` —— 光靠 warnings 会被忽略，
  订阅漏 P 就是这么来的
- 新增 16 条测试，核心两条验证过"撤掉修复会变红"

## 0.12.14 — 2026-10-22

**`--json` 真正可用；歧义时给结构化候选**

- **修（我上一轮的误判）**：0.12.11 我把 `music lyric` 的 `--json` 改名成 `--with-text`，
  理由是"`--json` 是全局标志、入口会剥掉它"。改名能绕过问题，但**没解决根因** ——
  `main.ts` 无条件剥掉 `--json`，导致任何命令都不能用这个名字。现在入口改为
  "命令自己声明了 `--json` 就补回去"（`restoreCommandFlags`），命令名恢复成 `--json`
- 返回键名对齐契约：`data.lrc` / `data.word`（原先是 `data.lyrics.line` / `data.lyrics.word`）
- **`LYRIC_AMBIGUOUS` 带 `details.candidates`**：排好序的候选数组
  （`ref` / `title` / `artists` / `durationMs` / `durationDeltaMs`），
  调用方直接取第一个重试即可，不必解析错误文案
- **修**：`music subscribe list` 新增 `qualityResolved` —— 实际会用的档位。
  `quality` 仍是原始的 null（"没指定过"本身是信息），脚本不用自己去读 config
- 测试：`restoreCommandFlags` 抽成纯函数并有测试；`--json` 那条验过"撤掉修复会变红"

## 0.12.13 — 2026-10-22

**`music covers` 改成以目录为准 —— 曲库没收录的专辑不再静默漏掉**

- **修（P2#13 根因）**：原来遍历 `allTracks()`，曲库没收录的专辑（手动放进去的、
  下载后没入库的、记录被 `forget` 掉的）**根本不在遍历范围里**。表现是
  `written: 118, failed: []` 看着全部成功，实际少一张，失败列表还是空的。
  现在先扫音乐根目录找出所有装音频的目录，再逐个处理
- 新增 `dirs`（扫到多少专辑目录）与 `hasCover`（跑完确实有 cover.jpg 的目录数）。
  恒等式 `dirs == hasCover + missing.length` 有测试钉住
- 新增 `--verify`：只自检不写，列出所有缺 cover.jpg 的目录
- 新增 `--dir <路径>`：只处理某个目录
- 判据改成"cover.jpg 在不在"，而不是"曲库记录 + 内嵌封面能不能读到"
- 上一版（0.12.12）的两处修复保留：一目录多首歌挨个试、同名专辑多目录

## 0.12.12 — 2026-10-22

**`music covers` 补上漏覆盖检测，并修两处会静默漏掉封面的逻辑**

- **新增 `missing`**：跑完之后**仍然没有 cover.jpg 的专辑目录**清单（带原因）。
  和原有的 `failed` 分工不同 —— `failed` 说"这一张为什么没写成"，
  `missing` 说"库里还有哪些目录是空封面"。后者才是脚本要用的判据
- **修**：一个目录里有多首歌时，原先只试**第一首**。第一首恰好没有内嵌封面
  （纯音乐 / 翻唱）就会误报"这目录没封面"，而后面那首其实有。现在挨个试到抠出来为止
- **修**：原先按"目录已处理过"跳过，而 `allTracks()` 是 `order by created_at desc`，
  同一专辑散在多个目录（合作曲按主歌手归目录后）时行为取决于注册顺序。改成按目录分组
- `music covers` 的 warnings 现在会区分"数据里就没有封面"和
  "有内嵌封面却没写出来" —— 后者是真正的 bug，值得单独提示
- **B 站音频的发行年份**：`pubdate` 本来就写成 `TDRC` / `DATE`，
  但视频没给发布日期时是**静默不写**。现在会进 warnings 说明，免得以为是 astra 漏了
- 新增 6 条测试，都验证过"撤掉修复会变红"

## 0.12.11 — 2026-10-22

**`music lyric` 三处实测反馈**

- **修**：制作信息行（`作词 / 作曲 / 编曲`）和歌名行（`年轮 - 张碧晨 (Diamond)`）
  会被播放器当歌词滚出来。之前只滤了酷狗 KRC 那一路，**网易云 LRC 那一路完全没滤**；
  逐字行因为带着 `<mm:ss.xx>` 标签，正文里混进一串时间戳数字，判据也不准。
  现在统一走 `stripNonLyricLines()`：剥掉逐字标签再判断，判据是"剥掉歌名和歌手后
  还剩多少实质内容"（≤4 字，或不含中日韩文字且 ≤12 字符）
- **修（我的锅）**：`--json` 从来没生效过 —— 它是**全局标志**，`main.ts` 在路由之前
  就把 `--json` / `--pretty` 从 argv 里剥掉了，命令根本收不到。改名为 `--with-text`。
  （`--json` 现在仍被静默吞掉，只是没有任何作用）
- **改进**：`--duration` 现在能在歧义时决胜 —— 多个版本都落在 ±3 秒容差内时，
  按"时长最接近"选。但要求**明显领先**（第二名至少差 1 秒），
  两个候选一样近时仍报歧义：那种情况下时长不构成证据，替用户选就是瞎猜
- 新增 5 条测试，都验证过"撤掉修复会变红"

## 0.12.10 — 2026-10-22

**补合集 ref 的入口级回归测试**

- `tests/collection-ref.test.ts` 原来只测 `parseCollectionRef` 这个纯函数 ——
  它证明"解析器认得这些写法"，但证明不了"三个命令真的用了它"。
  要是哪天某个入口自己写一份正则，那些测试照样绿，而那个命令已经认不出
  `season:<sid>` 了（v0.12.0 就退化过这一次）
- 新增的测试**对真命令调 `run()`**，比对同一批 ref 在
  `bili collection` / `bili bulk` / `bili subscribe add` 上的接受/拒绝是否一致
- 顺带钉住一条有意的不一致：`bulk` 认普通视频（配 `--all-pages`/`--pages`），
  另两个只认合集。哪天 bulk 不再支持，测试会提醒去改 usage

## 0.12.9 — 2026-10-22

**新增 `music lyric`：只取歌词，不下载音频**

- **新增**：`astra music lyric <关键词|ref> [--word] [--out <路径>] [--duration <秒>]`。
  给库里已有音频、想补歌词的场景用 —— 典型是 `bili get --audio-only` 下来的翻唱 mp3，
  重下会重复占盘，还会打乱已经整理好的文件名和标签
- 默认给逐行 LRC；`--word` 额外取酷狗逐字增强 LRC。`--out` 按既有约定落盘：
  `.lrc` 放逐字、`.line.lrc` 放逐行
- **`--duration` 是关键**：库里是 B 站音频时它不是网易云记录，逐字的时长校验
  必须用实际音频时长，否则三道闸门全对不上
- **不替用户选版本**：搜「年轮」第一条是汪苏泷 4:06 的男声版，张碧晨原版 4:35 排第二。
  歌名并列时报 `LYRIC_AMBIGUOUS` 并列出候选，带上歌手或 `wy:<id>` 才继续。
  逐字取不到不算失败 —— 返回 `word: null` 加一句原因，逐行照常给
- **修**：酷狗 KRC 的 `[total:0]` 被当成真实时长，与任何歌都差出几分钟，
  把**正确**的逐字歌词整批丢掉。0 现在按"读不到"处理
- **修**：KRC 里的「作词 / 作曲 / 编曲」行会被播放器当成第一句歌词高亮，现在过滤掉

## 0.12.8 — 2026-10-22

**改标签后 Kura 挂载盘上永远显示旧标签 —— 因为写出来的文件大小没变**

- **修（严重）**：重写标签时 padding 是固定长度（MP3 1024、FLAC 4096），改个标题
  文件总大小纹丝不动。而 rclone / WinFsp 挂载判断"远程文件变没变"**只比大小**
  （WebDAV 没有内容哈希，`vfsMeta` 里的 `Fingerprint` 就是字节数），于是挂载盘上
  一直是旧标签，刷新、重启都不管用。实测：原地覆盖成同样大小的新内容、mtime 明明
  变新了，挂载盘读到的仍是旧内容；差 1 个字节才会重新下载。日常最常发生的就是
  `年轮` → `花海` 这种**等字节长度**的改名，必中
- 现在 padding 由标签内容的 sha256 决定，落在 `[512, 1535]`。同一份标签算出同一个值
  （`retag` 重跑不会反复改文件），不同标签几乎必然算出不同值，总大小也就跟着变
- 那个 `_寒夜剩我一个人等清晨_《年轮》_AI東 雪蓮` 的长标题就是因为这个才一直不消失
- 测试：`tests/tags.test.ts` 加 3 项。**第一版写错了** —— 拿长短不同的标题去比，
  长度本来就会变，撤掉修复照样绿。改成两个**等字节长度**的标题（`年轮`/`花海`）后
  才真正抓到：撤掉修复，MP3 和 FLAC 两条都变红
- 注释：`embeddedIdentity` 只读前 64KB，大封面（B 站实测 148KB）会把 `TIT2` 挤出去，
  此时返回 null 表示"不知道"而非"不是这首"；`identityMismatch` 因此放行。行为本来就对，
  但没写清楚，容易被后来人"顺手修成"拒绝

## 0.12.1 — 2026-10-21

**修复 v0.12.0 的代理实现，其中一条会在配了代理之后静默改坏所有写请求。**

- **修（严重）**：经代理的请求一律被写成 `GET`、body 被丢弃。`proxy.include` 留空表示
  "全部走代理"，所以只设 `proxy.url` 不设 `include` 时，网易云登录轮询、红心、飞书 webhook
  全部变成无 body 的 GET —— 上游报错，但看不出原因。现在方法 / body / Content-Length 原样带过去，
  并新增 `PUT` / `DELETE` 的覆盖。`proxiedGet` → `proxiedRequest`
- **修**：经代理的请求绕过了 `retries`，5xx 不再重试。现在直连和代理走同一套重试
- **修**：代理连不上时错误漏成 `INTERNAL` / exitCode 1 / 不可重试。现在归一为
  `NETWORK_ERROR` / exit 5 / `retryable: true`，hint 指向代理网络
- **修**：入口判定在**路径含空格**时静默失效（退出码 0、零输出）。`URL.pathname` 是百分号编码
  路径，和 `argv[1]` 永远对不上；改用 `fileURLToPath` + `realpathSync`
- **修**：`steam-credentials.json` 没进 `.gitignore`（仓库是公开的），一个 `git add .` 就会把
  Web API key 推上去
- **修**：经代理时的 gzip/chunked 解压后没有同步 `Content-Length`，调用方会误判正文长度
- **修**：`appDetails` 的注释写"一次最多 50 个、内部分批"，实际是逐个请求并发 4，没有上限
- 测试：新增 `tests/proxy-transport.test.ts`（12 项，本地起真代理）与 `tests/entry.test.ts`
  （6 项，在带空格/中文目录里跑打包产物）。两条都验证过"撤掉修复会变红"
- 文档：README 补 Steam 与代理、更新规模数字；新增 `skills/steam/SKILL.md`；
  `deploy/README.md` 补 `proxy-net` 的前提与配置；`docs/PLAN.md` 勾掉 P4-1；
  `config list` 里写清 `proxy.include` 留空 = 全部走


## 0.12.7 — 2026-10-23

**修 `bili subtitle` 会返回别的视频的字幕 —— 同一个 BV 每次结果还不一样**

- **修（严重）**：字幕列表走的是不带签名的 `x/player/v2`。实测同一个 `bvid+cid` 连调 6 次：
  1 次返回**空的 `subtitle_url`**、1 次丢掉 `zh-CN`，URL 还停在过期的 CDN 值上不刷新
  —— 那个路径上的内容可能早换给别人了。改用 `x/player/wbi/v2`（带 wbi 签名）后，
  4 次调用内容哈希完全一致
- **新增自检**：字幕末条时间**超过**分 P 时长就判为串台、丢弃并给 `warnings`
  （原先 2 分 37 秒的视频配上了 28 分 36 秒的旅游 vlog 字幕）。只卡上限不卡下限 ——
  《年轮》4:32 的字幕止于 4:01 是正常的，片尾纯音乐本来就没词
- 空的 `subtitle_url` 直接过滤掉，不再让调用方 `fetch('')` 抛错
- 人工字幕（`zh-CN`）排在 ASR（`ai-zh`）前面写，两份都保留
- 返回值补 `cid` / `durationSec`，每份字幕补 `lastCueSec`，方便人工核对
- **顺带修**：`bili get --audio-only` 碰上非 DASH 的整段流（番剧、部分老视频）时，
  把**带画面的整段流**直接存成 `.mp3` —— 扩展名说谎、没有标签、没有 BV 号。
  现在这条路也过音频管道

## 0.12.6 — 2026-10-23

**B 站音频写入 BV 号：离开下载目录后还能追回原视频**

- **新增**：`bili get --audio-only`（`bili.tag=true`）现在额外写两个字段 ——
  `BILIBILI_BVID`（BV 号）与 `BILIBILI_URL`（可直接点开的视频地址）。
  MP3 走 ID3 的 `TXXX`，FLAC 走同名 Vorbis 键
- **背景**：`SOURCE_ID` 里本来就有 BV 号，但那个键名播放器不显示；音频一旦被转码、重命名、
  拖进别的库，就再也追不到是哪条视频了（提需求的人原话是要能回原视频补歌词 / 换画质）
- `music/tags.ts` 的 `TagData` 新增 `extra` 自定义字段表，两个域共用一套写法；键名统一大写
- `bili get --help` 与 `skills/bili/SKILL.md` 更正：`--audio-only` 输出的是
  `bili.audio-format` 决定的格式（默认 mp3），不是文档里一直写的 m4a
- 测试：`tags` 与 `bili-audio-tag` 两条都加了 BV 号断言，并验证过"撤掉修复会变红"

## 0.12.5 — 2026-10-23

**歌词文件改名：逐字写 `.lrc`，逐行兜底 `.line.lrc`**

- **修**：逐字歌词一直写成 `.word.lrc`，而播放器 / Navidrome 只按 `<歌名>.lrc` 找 sidecar ——
  换个扩展名等于永远不被读取，逐字歌词写了也没用。现在 `.lrc` 放逐字（增强 LRC 是普通 LRC 的超集，
  认普通 LRC 的播放器也能读），另存一份逐行的 `.line.lrc` 给不认逐字标签的播放器兜底
- 返回值新增 `lineLyricFile`；旧的 `wordLyricFile` 保留（指向同一份），不打断已有脚本
- **修**：任务项状态词统一为 `downloaded`（原 `done`）。`job --items` 与单曲 `data.status`
  现在同一套词，按 `== "downloaded"` 过滤不会再拿到空集合。带一条迁移把历史 `done` 改写成 `downloaded`
- 兼容：`.word.lrc`（存量文件名）仍然识别，`retag` 搬文件时三种命名都跟着走


## 0.12.4 — 2026-10-23

**内嵌歌词改为同步格式（Navidrome 不再显示"无歌词"）**

- **修**：写进文件的歌词是剥掉时间戳的纯文本，播放器解析不出滚动歌词。
  现在优先用逐字歌词（`<mm:ss.xx>`），其次普通 LRC（`[mm:ss.xx]`），纯文本只作最后兜底
- **修**：逐字歌词原本在**写标签之后**才取，内嵌永远拿不到它。改到写标签之前取一次，两处复用
- **新增** `music.lyric` 取值：`embed` / `embed-synced`（默认行为，带时间戳）、
  `embed-plain`（纯文本，给不认时间戳的老播放器）、`lrc` / `both` / `none`
- **修**：音乐订阅未指定音质时写死 `flac`，没有继承 `music.quality` 配置
- **新增** `astra music template`：列出全部模板变量与取值示例，可 `--set` 改模板。
  这些变量原先挤在 `config list` 一行描述里，说不清 `{albumartist}` 在合辑/合作曲上的差异
- **改进**：音乐订阅 list 的 `quality` 为 null 时输出 `qualityNote`，说明实际用哪个档位
- **新增** `astra music retag`：把已下好的歌按当前规则重写标签和落盘路径。
  默认只预览，带一次性令牌确认才动手；先算完全部目标路径、确认无冲突才改，
  写标签前后比音频哈希。这就把「合作曲归主艺术家」「群星合辑归 合辑/」等改动
  补到了存量文件上
- **修**：`retag` 重写标签时把老文件里的纯文本歌词原样写回去，等于抵消本次修复。
  改为优先读同目录的 `.word.lrc` / `.lrc` 换成带时间戳的，都没有才沿用原值
- **修**：`retag` 会拿曲库里过期的 `native_id` 去查专辑，而网易云的 id 会被另一首歌复用 ——
  实测随手编的 `999001` 是 Anouar Brahem 的《Claquem les voiles》。不看一眼就会把文件
  搬进完全不相干的歌手目录。现在先核对标题 + 首位歌手，对不上就整组跳过并说明原因
- **修**：`retag` 的预览里 `summary` / `sample` 被令牌结构里的 `preview` 字段顶掉了，
  调用方看不到"要动几个、动到哪"
- 测试：retag 冲突检测（同目标 / 目标被占 / 大小写不敏）、音频载荷哈希不变、
  `.lrc` 跟随、曲库路径同步、id 对不上时拒绝迁移


## 0.12.3 — 2026-10-23

**修合作曲被拆成假歌手目录（P0），以及一批一致性问题**

- **修（P0）**：合作单曲落盘到「Lady Gaga, Bruno Mars」这种假歌手目录。两处一起改：
  1. 源头：`albumInfo` 优先取专辑的 `artists` 复数字段，而网易云会把**曲目歌手**灌进这个字段。
     改为单数 `artist` 优先，复数只兜底
  2. 下游：`albumArtistsFor` 去掉"专辑级有多个就 join"的分支，**永远只返回一位**。
     只修源头不够 —— 专辑级真的写了多个名字时仍会拼
  实测 `Lady Gaga/A Star Is Born Soundtrack/12 Shallow.flac`、`Lady Gaga/Die With A Smile/01 ...`
- **修**：`bili subscribe list` 增加 `ref` 字段，可直接喂给 `collection` / `bulk` / `subscribe add`
  （原字段 `target` 保留，不打断现有脚本）
- **修**：`vr login` 两步验证的提示写 `astra vr login 2fa <code>`，照着敲会报「参数太多」。改为 `--code`
- **修**：`bili bulk` 新增 `--pages 1,3-5`，按分 P 选择性下载（原来只能全下或只下 P1）
- **新增**：模板变量 `{artist_list}`（分号分隔）与 `{source}`（音源标识）
- **改进**：`help` 的 conventions 写清两套 status 的区别 —— 单次操作用 `downloaded`，
  后台任务项用 `done` / `skipped`。混用会静默得到空集合
- **改进**：订阅的 `quality` 为 null 时输出 `qualityNote`，说明运行时实际用哪个档位
- 测试：新增合集 ref 三种写法的回归测试（防 `season:<sid>` 再退化）、`--pages` 解析测试、
  专辑艺术家取值测试


## 0.12.2 — 2026-10-23

**音乐：合辑归到一处，专辑艺术家不再拼一串**

- 合辑（网易云专辑歌手是「群星」）落到 `合辑/<专辑>/`，不再每个歌手各起一个目录。
  目录名可用 `music.compilation-dir` 改，设成 `Various Artists` 就让 Navidrome 按惯例归类
- 合辑的 `album_artist` 标签写 `Various Artists`（Navidrome / Plex 认的标准值，「群星」它们不认）
- 新增模板变量 `{primary_artist}`：只取第一位歌手。原来的 `{artist}` 仍拼全部歌手
- 合辑只影响新下载；已下好的文件不动


## 0.12.0 — 2026-10-21

**新增 Steam 域 + 代理基础设施**

- `steam wishlist`：愿望单，带名字/价格/折扣/加入日期。实测 111 个条目
- `steam inventory`：公开库存（CS2、Steam 卡牌等）。**当前被 Steam 限流（429）**，功能完整但环境不通
- `steam me` / `steam doctor`：玩家资料与自检
- `steam auth set-user/set-key/clear`：凭据存在本机，权限 600，key 只显示 8 位指纹
- **按域走代理**：`proxy.url` / `proxy.include` / `proxy.exclude`。Steam 走代理，B 站网易云直连
- 零依赖实现 HTTPS CONNECT 隧道（`core/proxy.ts`），自己解 chunked 与 gzip

**基础设施解耦**：mihomo 从 `asf_default`（ASF 项目的网络）抽到独立的 `proxy-net`。
之前代理的可用性被绑在挂卡服务上，ASF 一重建就断。

**修**：`https.request` 在已握手的 socket 上会二次握手，导致 Steam 返回 400；429 现在标为可重试并给提示


## 0.10.7 — 2026-10-21

- 修正上下文阈值：`threshold_tokens` 从 8 万放宽到 40 万（1M 窗口的 40%）。
  实测 WorkBuddy2API 支持 prompt cache、第 2 次起命中 99.9%，"重读历史"并不等于付全价，
  早压缩的收益远小于丢掉有用历史的损失。换模型提醒的阈值同步放宽到 40 万


## 0.10.6 — 2026-10-21

- Hermes 配置加上下文成本控制：`compression.threshold_tokens: 80000`（到 8 万就压缩，不等比例阈值）、
  `model.switch_context_confirm_tokens: 100000`（换模型时提醒）
- 飞书链路实测通过：用户在飞书里发 `/model` 得到正常响应与提醒


## 0.10.5 — 2026-10-21

- 修：`astra audit` 的 usage 里写了 `--domain / --failed / --since / --limit`，但这四个选项一个都没声明，
  照着用法敲会报 "Unknown option"。已补上声明
- 新增命令一致性测试：所有命令的 usage 提到的 `--选项` 必须在 options 里声明过，
  并检查命令名唯一、usage/summary 齐全
- 部署侧：清掉 NAS 上重复的旧 skill 目录（`vrchat` 与 `astra-vrchat` name 相同）、
  把 `bili` 统一成 `astra-bili`，三个 skill 的目录名现在与 frontmatter 的 name 一致


## 0.10.4 — 2026-10-21

**UP 主全量投稿做成了。**

- `bili space <mid> --videos [--keyword 词] [--limit N] [--download]`
- 走 `series/recArchivesByKeywords`（`keywords` 留空即全部），**免签名免登录**。
  实测「老番茄」返回 682 个投稿，带关键词能按标题筛
- 之前放弃是只盯着 `space/wbi/arc/search` 加参数（签名/设备指纹/浏览器头全试过）。
  方向错了：**换个功能相近但风控不同的接口**才是解法。线索来自社区文档存档里的
  "另见 根据关键词查找视频，功能基本相同，暂未发现风控校验"


## 0.10.3 — 2026-10-21

- 新增 `bili space <UP链接|mid:546195>`：列出某个 UP 的**合集与系列**
- **全量投稿接口做不了**：`space/wbi/arc/search` 试了 wbi 签名、完整浏览器头、设备指纹
  （`buvid3`/`buvid4`）、移动端接口，一律 `-352` / `-412`。参数越像浏览器封得越狠，不硬啃
- 替代方案实测可用：`seasons_series_list` **免签名**就能列合集/系列，
  而 UP 的视频绝大多数按合集组织，所以"列合集再逐个下"覆盖了大部分需求
- 补：系列名要单独查 `/x/series/series`；UP 名要查 `/x/web-interface/card`（合集 meta 里的 name 是合集名）


## 0.9.3 — 2026-10-21

- 部署：放开 `/opt/astra/skills` 写权限，让 Hermes 能自己维护技能文档
  - 挂载去掉 `:ro`；写入白名单用**环境变量** `HERMES_WRITE_SAFE_ROOT`（不是 `config.yaml` 的键）
  - 实测判定：skills 下可写，`/opt/hermes` 代码与 `/etc/passwd` 仍被拒


## 0.10.2 — 2026-10-21

- 新增 `astra backup [list|restore]`：曲库数据库（VACUUM INTO 一致快照）与三个会话文件，
  默认留 7 份；`restore` 会先把当前库改名保留，有任务在跑时拒绝
- 新增写操作审计：红心 / VRChat 的加好友、退群、收藏、改状态等都留痕，
  `astra audit [--domain|--failed|--since]` 可查，`audit prune` 只留最近 1000 条
- 修：审计的 detail 原本按字符截断 JSON，切成半个字符串导致整条记录读不出来；改成超长时记明确的截断标记


## 0.10.1 — 2026-10-21

- `astra login` 现在也列 VRChat 的登录状态；新增 `astra login clear [域]` 清理坏掉的会话文件
  （会话文件权限不对、内容坏了导致 logout 都进不去时用）
- `doctor` 增加磁盘用量：音乐 / 视频目录各占多少、所在文件系统还剩多少，剩余低于 10GB 会告警
- 实测 NAS：音乐 501MB/34 文件、视频 277GB/240 文件、磁盘剩 2.5TB


## 0.10.0 — 2026-10-21

按使用反馈补 P2 两项。

- **`bili search`**：视频 / UP 主搜索（wbi 签名）。**不给列某 UP 的全部投稿** ——
  `space/wbi/arc/search` 带签名也返回 -352 风控（实测）
- **`bili collection`**：只列合集 / 系列 / 收藏夹清单，每项带 `downloadWith`
- **`bili subscribe add/list/set/remove/run`**：定时盯合集 / 系列 / 收藏夹，出新视频自动下。
  复用音乐的 `subscriptions` 表；第一次跑只记基线（否则会把整个合集当新视频一次下几百个）


## 0.9.3 — 2026-10-21

- 新增跨域统一任务入口：`astra jobs` 一次列出所有域的任务（带 domain 标签与按域统计），
  `astra job <id>` 不用先知道任务属于哪个域就能查进度 / 取消 / 继续
- 修：`jobs.quality` 原本是 NOT NULL，导致没有"档位"概念的任务（如 VRChat 类）建不出来。
  迁移重建了这张表，`quality` 改为可空；已在真实数据库上验证（4 个任务、23 项全部保留）


## 0.9.3 — 2026-10-21

按实际使用反馈补的两项（合集链接的 P0 已由 20a6827 修复）。

- **`bili get --audio-only` 一条龙**：转码 → 写标签（title/artist/album/date）→ 内嵌封面。
  新配置 `bili.audio-format`（mp3 默认）/ `bili.audio-bitrate` / `bili.tag`。
  分 P 视频用分 P 名当 title；结果里 `coverEmbedded` 标明封面已内嵌，`videoCodec` 不再把封面误报成视频流
- **`music upgrade [--scan N] [--apply]`**：先问"现在能拿到什么"，确实更好才列入。
  与 `have --low` 的区别：低规格 ≠ 能升级 —— 实测曲库里 12 首"低于 24bit"，
  逐首问官方后没有一首真能升（母带就是 16bit）。并区分"查不了"与"升不了"


## 0.9.0 — 2026-10-21

按实际使用反馈补的三项。

**P0 修：合集链接**
- `bili bulk` 现在认 `collectiondetail?sid=` / `seriesdetail?sid=` / `lists/<id>` 链接，
  以及 `season:<sid>` / `collection:<sid>` / `series:<mid>/<sid>` 简写
- 实测发现 **mid 其实可省略**（`seasons_archives_list` 只给 season_id 也能返回）；
  之前那次 404 是 sid 本身不存在，被误读成"缺 mid"

**P1 音频下载一条龙**
- `--audio-only` 现在自动完成：转码 → 写标签（title/artist/album/date）→ 内嵌封面
- 新配置 `bili.audio-format`（mp3 默认 / flac / m4a）、`bili.audio-bitrate`、`bili.tag`
- 分 P 视频用分 P 名当 title（那才是"这首"的名字）
- 结果里 `coverEmbedded` 标明封面已内嵌，`videoCodec` 不再把封面误报成视频流

**P1 音质升级**
- `music upgrade [--scan N] [--apply]`：先问"现在能拿到什么"，**确实更好**才列入
- 与 `have --low` 的关键区别：低规格 ≠ 能升级。实测曲库里 12 首"低于 24bit"，
  逐首问官方后没有一首真能升（母带就是 16bit）
- 区分"查不了"（未登录/网络）与"升不了"（母带就这样）


## 0.9.0 — 2026-10-21

补完 B 站、媒体、音乐三处缺口。

- `bili later`：稍后再看，可 `--download` 一键批量下（需登录）
- `bili history`：观看历史，同上
- `media concat`：按顺序拼接；参数一致时直接拷流，不一致自动重编码并提示
- `media watermark`：文字 / 图片水印，自动找中文字体
- `music covers`：给专辑目录补 `cover.jpg`（从文件内嵌封面提取，不联网）
- `music m3u`：导出 M3U8（用 UTF-8 而非本地编码，中文路径不乱码）
- 修：封面提取漏跳 FLAC PICTURE 的 desc 与宽高字段，永远返回 null
- 修：水印位置公式用 `w/h`（画面尺寸）而非 `text_w/text_h`，水印被推出画面外
- 修：拼接重编码时 scale 定义了却没接进 filter 链，concat 报参数不匹配


## 0.8.5 — 2026-10-21

- VRChat 补群组：`vr groups info`（详情 + 成员 + 角色 + 启用权限 + 公告）、`vr groups member`、
  `vr groups join` / `vr groups leave`（写操作，走确认）
- 加入需审批的群只会变成「申请中」，命令说明里提醒用 `groups member` 再确认


## 0.8.4 — 2026-10-21

- VRChat 补经济类：余额改用正确的 `GET /user/<built-in function id>/balance`（原先是 `/user/subscription`），
  `vr economy` 顺带给出各类型收藏上限，新增 `vr transactions` 交易明细
- 只读，不发起任何交易；余额缺失时是 null 不是 0


## 0.8.3 — 2026-10-21

- VRChat 补三块：收藏分组的建/删、头像切换与回退、平台系统信息与权限位清单
- `vr system` 不用登录就能看在线人数和上游时间；`vr permissions` 要登录，返回的是**平台定义了哪些权限**而非本账号的权限
- 删收藏分组前会先报出分组里有几个收藏（删分组会连带没掉）


## 0.8.2 — 2026-10-21

- 新增 `astra login`：一次看所有域的登录状态（谁登了、哪个会话文件坏了、怎么登）
- 会话文件坏了（空 / 权限过宽 / 非法 JSON）单独报 `stale_file`，而不是笼统说"未登录"——
  后者会让人去重新扫码，但真正的问题是权限
- 修测试：`withHome` 写成同步包装，`finally` 在 `await` 前就删了目录，几项断言其实没生效


## 0.8.1 — 2026-10-21

- 修：`bili bulk` 的 help 说支持合集链接，实际只认 BV / av / 视频链接，传
  `space.bilibili.com/<mid>/channel/collectiondetail?sid=xxx` 会报 `BILI_BAD_TARGET`。
  现在支持 collectiondetail 与新版 lists 链接，以及 `season:<mid>/<sid>`
- 合集拉取需要 **mid + season_id 两个参数**，只给 sid 接口会 404（实测）


## 0.8.1 — 2026-10-21

- 新增 VRChat 域（`astra vr ...`）：登录（含两步验证）、账号、好友、通知、世界、实例、群组、头像、收藏、余额
- 写操作（加/删好友、收藏、邀请、改状态、通知已读）统一走**预览 + 一次性令牌**二次确认
- 抽出 `core/confirm.ts` 作为通用的写操作确认机制，音乐域的红心也走同一套规矩
- 实测要点：VRChat 必须带 User-Agent（缺了被 Cloudflare 拦成 403）；`/health` 需要登录，探活改用 `/config`


## 0.8.0 — 2026-10-21

新增媒体处理域，并补齐 B 站三个能力。

- **`media` 新域**：`info`（读实际参数）、`audio`（抽音轨）、`cut`（裁剪）、`transcode`（转码/换容器）、`thumbnail`（截图）
- **铁律**：输出路径绝不能等于输入。抽音轨曾因扩展名推断错误 + `--overwrite` 把源视频截成 5 秒
- 同格式转码自动加 `.transcoded` 后缀，裁剪用 `.cut`
- `bili danmaku`：弹幕转 ASS（滚动、颜色、描边），默认只留滚动弹幕、按时间分摊避免刷屏
- `bili popular` / `bili weekly`：综合热门与每周必看
- ffmpeg 执行器抽到 `media/run.ts`，B 站与媒体处理共用


## 0.7.0 — 2026-10-21

- 任务体系抽到 `core/jobs.ts`，音乐与 B 站共用：各域只注册"一项怎么处理"，生命周期（起进程、并发、取消、恢复、通知）统一管
- B 站批量任务：`bili bulk`（收藏夹 / 合集 / 一个视频的全部 P），`bili job / jobs / job cancel / job resume`
- 修复重复判定只认 id 的问题：新增"标题 + 歌手 + 时长分桶"指纹，同一首歌换 id 出现时不再重下覆盖
- `music have --refresh` 顺带全量重算指纹
- 新配置 `bili.concurrency`（1..3，默认 1）
- 不支持按 UP 主主页批量：B 站投稿接口返回风控页


## 0.6.0 — 2026-10-21

- 新增红心 / 取消红心：`music liked --like <ref>` / `--unlike <ref>`
- **写操作必须二次确认**：第一次只返回预览和一次性令牌（5 分钟、单次有效），必须带 `--confirm <token>` 才真正执行。AI 没法一句话就把用户的歌单改了
- 已经是目标状态的歌自动跳过；下架歌如实报「下架歌曲无法收藏」
- 实测批量接口不可用（`trackIds` 数组返回 400），改为一首一首执行，单首失败不中断整批


## 0.5.0 — 2026-10-21

- 曲库记录母带规格：采样率 / 位深 / 声道，以及封面、歌词、逐字歌词是否齐全。老记录用 `music have --refresh` 回读文件补齐
- `music have` 显示规格与码率；`--low` 直接列出有损或低于 24bit 的歌（回答"哪些还能升级"）
- 统计按真实规格分组（`44.1k/16`、`96k/24`），不再只看档位名
- 新增订阅：`music subscribe add/list/set/remove/run`。定时盯歌单 / 专辑 / 歌手，出新歌自动下
- 订阅用**曲目集合差集**判断新歌（平台的上架时间不可靠）；第一次只记基线，不会把整个歌单重下一遍

新增第二个能力域：**B 站视频下载**。

- `bili get`：BV 号 / av 号 / 视频链接 / b23.tv 短链；多分 P 用 `--page 2,5-8` 指定，`--audio-only` 只取音频
- DASH 音视频分流下载后 ffmpeg 合并（`-c copy` 不重编码），自动在 baseUrl / backupUrl 间回退
- 下完用 ffprobe 核时长与流，报告实际分辨率与编码
- `bili login start / poll / account / logout`：扫码登录。**未登录画质封顶 360P**，登录后才可能到 1080P60 / 4K
- `bili info`（`--probe` 看实际可得画质）、`bili subtitle`（字幕转 srt）、`bili doctor`
- wbi 签名（`w_rid` + `wts`）
- 把路径模板抽到 `core/template.ts` 供音乐与视频共用；修掉"空变量残留 `01 .mp4`"的问题
- 修：入口文件判断原来只认固定文件名，产物改名后会静默不执行


## 0.4.0 — 2026-10-21

- 新增逐字歌词：网易云没有逐字（`klyric` 实测恒为空），改从酷狗取 KRC，解出后另存 `.word.lrc`（增强 LRC）
- KRC 解码：`krc1` 头 + 16 字节循环密钥 XOR + zlib。不是流传的"整体异或 0x64"，那种解不开
- **错位防护三道闸门**：搜索候选时长（±3s）→ krcs 候选时长（±3s）→ KRC 头 `[total:]`（±5s）。任何一道不过就放弃逐字、保留逐行，宁可没有也不给错的
- 修：搜索候选找不到时长匹配时原本会回退到第一条，等于绕过闸门 —— 改成直接放弃
- 新配置 `music.wordLyric`：`auto`（默认）/ `off`


## 0.3.1 — 2026-10-21

- 取最优：不再"拿到请求档位就收"。官方按 24bit → flac 的顺序问，音源也往最高档找，最后在所有路线里挑最好的（采样率 > 位深 > 码率 > 格式）
- 修：原来只看码率，会选到 44.1kHz 高码率而丢掉 96kHz/24bit 的版本
- 官方已经是 24bit 时直接收工，不再问音源


## 0.3.0 — 2026-10-21

- 新增官方取链通道：用登录账号向网易云要播放地址，排在洛雪音源之前。VIP 账号实测能直接拿到 24bit FLAC（3.2Mbps / 86MB）
- 下载结果里的 `source` 现在会显示 `official` / `qdy@wy` / `qdy@kw`，能看出是不是走了官方
- 官方不给地址不算失败：下架 / 地区限制时自动回落到音源，把理由写进 `attempts`
- 修：刚签发的官方地址立刻请求可能 403，加了退避重试


## 0.2.0 — 2026-10-21

- 新增网易云扫码登录：`music login start / poll / wait / account / logout`。二维码出 PNG 文件（自带编码器，零依赖），交给 Hermes 用 `MEDIA:` 发图
- 新增 `music playlists`（我的歌单，自建 + 收藏）、`music daily`（每日推荐，可 `--download` 直接开任务）、`music liked`（我喜欢的音乐 / `--check` 批量查红心）
- 所有网易云请求带上会话 cookie：私人歌单、日推这类账号内容现在可见
- 加密模块 `crypto.ts`（weapi / eapi），补了确定性测试

## 0.1.3 — 2026-10-21

- deploy/hermes 增加派生镜像 Dockerfile：官方镜像运行期装不了飞书 SDK，必须预装 lark-oapi
- 部署文档补上权限、PATH、白名单与换模型的坑

## 0.1.2 — 2026-10-21

- 部署方案改为 Hermes（飞书长连接）+ astra 同容器，模型走同机 WorkBuddy2API：`deploy/hermes/` 下给出 compose、Hermes 的 config.yaml 与两份 env 模板
- skill 声明 `ASTRA_HOME` / `ASTRA_MUSIC_DIR`，Hermes 过滤子进程环境变量时会放行

## 0.1.1 — 2026-10-21

- 修复：酷我同曲路线可能拿到另一首歌（实测 アイドル 的直链是 夜に駆ける）。拿到文件后核对自带标题与 FLAC 实际时长，对不上就放弃这条路线
- `job` 结果加上音质分布；成功项的提醒（音质降级等）改放 `note`，`error` 只在失败时出现
- 输出被管道提前关闭（`| head`）时不再抛 EPIPE 堆栈

## 0.1.0 — 2026-10-21

首版：音乐下载。

- `music get`：关键词 / 网易云链接 / 短链 / ref 一条命令下完；拿不准时返回候选（带翻唱 / Live / 伴奏等标记），不替用户选
- 同一首歌收录在多张专辑时优先原专辑，其余作为 `otherVersions` 返回
- 取直链：洛雪音源 × 网易云 / 酷我同曲两条路线 × 档位从高到低，每个地址实测格式与码率；`quality` 是实测值，没达到请求档位时 `downgraded: true`
- 下载后写标签（ID3v2.4 / FLAC Vorbis Comment）、1200px 封面、歌词（内嵌 + 双语 .lrc），写前写后校验音频字节不变
- 曲库去重：已下过的返回 `already_have`
- 专辑 / 歌单 / 歌手 / 多首：后台任务，`job` 查进度、`--wait` 等待、`cancel` / `resume`，中断可恢复
- `music source add/list/remove/enable/disable/test` 管理音源脚本
- 后台任务结束可推送到飞书群机器人 webhook
- `help` / `--help` 输出给 AI 读的命令说明；`doctor` 自检
