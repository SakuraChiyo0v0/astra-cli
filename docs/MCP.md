# Astra MCP

运行 `astra mcp serve`，用 HTTPS 提供无状态 Streamable HTTP，路径为 `/mcp`。仅支持 POST。使用同一 ASTRA_HOME、网络和媒体挂载，设置 ASTRA_MCP_CERT、ASTRA_MCP_KEY（PEM 文件路径）和 ASTRA_MCP_PRINCIPAL（允许的 service 名，多个名字用英文逗号分开，逐个精确匹配）。默认监听回环地址的 9120 端口，可用 ASTRA_MCP_HOST 和 ASTRA_MCP_PORT 指定。容器只映射到可信内网，不转发到公网。CLI 升级后重启独立 MCP 服务以加载新版本，原有 worker 保持原版本。

## 个人设备全开

2.6.0 起，自己完全信任的设备只需一次授权。**这台设备的有效令牌等同于本机所有者权限**，包括删除数据、写库、管理插件和账号。已启用及以后新增的命令都会开放。请只为自己保管的独立设备开启。

已有服务在服务端用本机文件 owner 预览。把 `laptop` 换成服务名，核对 `grants`、`added`、`removed` 和服务名单。交互式终端执行第二条并确认，脚本在第二条后加 `--accept-plan <本次 planDigest>`。

```sh
astra plugin access laptop owner --dry-run
astra plugin access laptop owner
astra plugin access laptop
```

新设备把前两条中的 `plugin access` 换成 `mcp pair`，按下节交付令牌。已有设备沿用原令牌，服务名单不变。两种方式都不需要 `--only`、插件只读共享、用途声明或额外开关。服务端用文件 owner 启动，每次请求都核对设备令牌和服务名单，执行前再核验一次目标命令与授权。普通 CLI 直接带设备令牌仍是服务身份。`*`、`mcp.*` 和 `mcp.trusted` 不含所有者授权。

- 用 `plugin access laptop` 查看 `effectiveMode` 和 `visible`。客户端仍只有 `astra_help` 和 `astra_run`。前者留空查看总数，后者执行 `auth whoami` 查看 `identity.kind` 和 `mcp.service`。审计保留设备名。通过 MCP owner 执行 `auth token create` 时只返回本机交付路径，私密取用后妥善清除交付文件。
- 目录排除隐藏的内部命令和启动服务自身的 `mcp serve`。命令确认、插件签名和数据库表授权、上游登录、执行节点与挂载要求继续生效。共享实例中依赖本机进程的操作仍需在绑定的执行节点运行。
- 用 `astra plugin access laptop off` 撤回用途角色，手工角色保留。用 `astra mcp pair laptop off` 同时撤销配对令牌。变更对下一次请求生效，已开始的任务不受影响。若手工角色另有 `mcp.owner`，需单独撤回。旧服务令牌泄露时直接用 `astra auth token revoke <令牌编号>` 吊销。

## 首次配对

从 2.4.0 起可以在本机用一条命令创建独立服务、授予用途角色并签发限期令牌。每台设备取一个新名字。已经手工创建的服务用 [`plugin access`](#按用途授权) 调整权限，配对不会接管同名账号。

1. **服务端一次设置。** 保留 HTTPS 证书、私钥和既有名单。只允许配对设备时设置 `ASTRA_MCP_PRINCIPAL=@paired`。保留旧服务可写成 `ASTRA_MCP_PRINCIPAL=desktop,@paired`。首次切换配置或更新服务版本后重启 `astra mcp serve`。以后新增、撤销配对无需重启。也可以继续只列出精确的服务名。
2. **本机选择命令。** 在同一实例用文件 owner 操作。只读查询需要先在安装或更新对应包时加 `--service-read allow` 并确认。下面以只给笔记本共享已批准的游玩摘要为例。

```sh
astra mcp pair laptop personal --only vrcx.session
```

3. **交给客户端。** 在终端核对设备名和范围，确认后查看 `data.tokenFile`。令牌只写入 `ASTRA_HOME` 下的新文件，私密导入对应客户端的 Bearer 凭据字段。不要把令牌、文件或备份发到聊天里。文件在 POSIX 上以 `0600` 创建，Windows 继承实例目录的访问权限。妥善保管或在导入后移除交付文件。配对不会替你修改客户端或真实服务配置。
4. **验收。** 在设备上运行 `astra_help` 和获准的查询。`@paired` 每次只接受有效的配对令牌。同名服务的手工令牌不会因此获准。显式列出的服务名仍按原规则接受该账号的有效令牌。

| 目的 | 本机命令 |
| --- | --- |
| 先看范围，暂不签发 | `astra mcp pair laptop personal --only vrcx.session --dry-run` |
| 查状态、到期时间与命令限制 | `astra mcp pair laptop --only vrcx.session` |
| 调整用途，保留令牌 | `astra plugin access laptop public --only weather` |
| 只撤回用途角色，保留令牌 | `astra plugin access laptop off` |
| 断开设备，撤销配对令牌并解绑用途角色 | `astra mcp pair laptop off` |

令牌默认 90 天，首次配对可加 `--days 30`，范围 1 至 3650 天。仅在签发时返回交付路径。令牌遗失请先断开，再重新配对。到期可直接重配，仍有额外令牌或手工角色时请另选设备名。撤销保留手工角色和手工令牌，已经开始执行的操作不会回滚。非交互环境先用 `--dry-run`，核对后在相同命令中将它改成 `--accept-plan <planDigest>`。用途或有效期改变后须重新预览。

## 访问控制

服务启动沿用本机认证。为客户端创建独立 service 和角色，按需授予精确命令 scope，签发独立令牌，客户端用 Bearer 请求头发送。吊销用 `astra auth token revoke <id前缀>`。不向客户端分发 owner 令牌。

除上面的所有者模式外，服务每次验证身份，取角色与 `src/core/mcp-policy.ts` 的交集，子进程再用调用者令牌走一遍 CLI 的路由和鉴权。默认受限模式按命令和参数清单开放。单独授予 assets.read-owner 才允许 service 通过 lib stats、lib find、lib where 读本机 owner 的资产，不含其他主体私有记录。任务仍按发起人隔离。

## 按用途授权

在服务对应的实例里使用本机文件 owner。先用服务名查看已有权限，或者只看关心的命令。以下例子用 `desktop` 代表一台设备。

```sh
astra plugin access desktop --only weather,vrcx.session
astra plugin access desktop
```

`checks` 逐项给出原因和操作提示。未安装、已停用、插件损坏、尚未批准共享、服务角色缺少命令、服务不在当前名单中会分别提示。没有设置 `ASTRA_MCP_PRINCIPAL` 时，`allowlist` 显示 `unknown`。本机诊断只能说明当前环境，实际接入还需在对应客户端用 `astra_help` 验证。

| 用途 | 本次计划能授予的范围 |
| --- | --- |
| `owner` | 本机所有者的业务及管理命令，含以后新增的命令，不接受 `--only` |
| `public` | 已批准的公开查询，例如天气、B 站搜索、音乐搜索 |
| `personal` | 上述查询及已批准的个人历史、收藏、游玩时长摘要等 |
| `execute` | 必须使用独立服务并通过 `--only` 点名。包括 `bili.get`、`music.get` 和正式包在 `assistant.execute` 中声明的前台命令。允许所选命令的下载和写入参数 |
| `off` | 移除本工具为该账号管理的用途角色，保留手工角色和令牌 |

**先核对包，再决定哪个助手能用。** 例如只给这台设备查看最近一次游玩摘要。首次安装时先预览 `astra plugin install vrcx --service-read allow --dry-run`。已安装时可用同版本 `plugin update vrcx@1.0.0 --service-read allow --dry-run`，版本以 `plugin info vrcx` 为准。确认这一步会在本实例开放该包的指定查询，已有精确角色的账号也可能因此获得访问。仅核对通过后继续。

```sh
astra plugin access desktop personal --only vrcx.session --dry-run
astra plugin access desktop personal --only vrcx.session
astra plugin access desktop --only vrcx.session
```

第二条在交互式终端询问一次。脚本请在相同参数后附 `--accept-plan <本次 planDigest>`，仅 `applied: true` 表示已应用。核对 `previous`、`grants`、`added` 和 `removed`。每次配置会**替换这个用途角色的完整权限**，要保留多项时在 `--only` 后用英文逗号全部列出。`public` 和 `personal` 不提供 `--only` 时只选当下满足用途的命令。`execute` 要求指定命令。只有 `owner` 会自动授予未来新增的命令。若已有手工角色会被连带扩权，或用途角色被其他账号共用，命令会停止。

`plugin access` 也能创建 service 并配置用途角色，令牌仍由你单独管理。新设备建议直接用 [`mcp pair`](#首次配对)。手工服务继续使用原有名单和令牌。`plugin access desktop off` 仅撤回此用途角色。

**按用途受限的设备。** [普通插件声明](plugins.md#由插件声明助手用途)的命令会自动出现在相应的用途预览中。宿主同时记录命令和当时的用途。把公开查询改为个人查询、执行命令或撤掉声明，原有授权都不能直接沿用。仅有通配符、同名命令或可信模式也不能替代用途授权。按新用途重新核对包和设备即可。

**个人查询模式下的游玩摘要**仅限正式签名的 `vrcx`（stable-7 起）和无参数 `vrcx session`。宿主用固定查询确认单账号，再按默认 5 分钟间隔返回时长统计或数据不完整状态。多个账号时拒绝合并。服务不能指定账号、调整间隔、读取表、查询好友或列出世界访问记录。数据库权限与共享批准分别绑定确切包，停用、换包或移除后须重新核对。

## 选择权限

| 身份 | 启用条件 | 插件范围 |
| --- | --- | --- |
| 普通 bot | CLI 令牌、`bot.read`、逐条授权、包的只读审批 | 只限公开查询清单，不接入 MCP，不含个人历史、收藏和订阅 |
| 受限 service | MCP 服务名单、逐条授权、包的只读审批 | 按受限目录和参数清单查询 |
| CLI service | 另有 `mcp.cli` | 扩展命令目录，插件仍按审批范围只读 |
| 可信 service | 同时具有 `mcp.cli`、`mcp.trusted` 和精确业务权限 | 可执行正式签名插件支持的前台业务，包括带写参数的操作 |
| 本机 owner | 本机文件令牌 | 包管理、身份变更和业务操作。后台任务还须在绑定的执行节点运行 |
| MCP owner | 名单内的独立设备和显式 `mcp.owner` | 使用本机所有者权限，保留业务检查和执行节点要求 |

账号名不决定权限。现有 `mcp.cli` 不会自动获得可信权限。各角色取并集，单独的开关会对该账号已有的**所有精确授权**生效。首次初始化仍可在本机运行 `astra auth owner-token`。

未启用 `owner` 时，远程身份管理需要在可信 service 上再授予 `mcp.identity-admin`，并逐条授予所需命令。支持 `auth.owner-token`、`auth.role.add/grant/revoke`、`auth.principal.add/grant/disable/purge`、`auth.token.create/revoke`（斜线分隔的操作分别授权，例如 `auth.role.grant`）。通配符不能替代开关或精确授权。直接使用 service 令牌运行 CLI 不会获得这项委托。

这些命令可改变其他主体权限、签发令牌或轮换本机 owner 令牌。仅授予能完全管理实例的客户端，并核对其已有角色。升级前检查原有的 `auth.*` 精确授权，降级到 2.0.0 前复核角色，因为旧版不检查新开关。

## CLI 模式

为可信 service 单独建立一个角色，显式授予 `mcp.cli` 和需要的精确命令 scope。只有字面值 `mcp.cli` 才启用 CLI 模式。它本身不给任何业务权限，通配符也不能代替这个开关。每次请求重新计算可见范围。CLI 模式会放宽受限目录与参数清单，保留命令路由、主体身份、本机限制和写参数检查。通配符可能开放敏感的核心管理能力，应只授权用到的命令。避免在聊天、日志或持久化配置中输入凭据。

在这种模式下，隐藏 worker、兼容别名、`mcp serve`、`mcp pair` 和标记为 `localOnly` 的命令不属于 RPC 目录。插件管理、外部 CLI 适配器和只允许本机处理的旧任务都不能由服务调用。普通模式的插件拒绝 `--download`、`--out`、`--notify`、`--force`、`--apply`、`--save`、`--upload` 和 `--sync` 等写参数。使用 `astra_help` 查看可用参数，`astra_run` 不接受 `--help` 或 `-h`。

部署时先创建未绑定的角色，核对 scope 后用 `astra auth principal grant <service-name> <role>` 单独绑定。保留之前的受限角色。撤回用 `astra auth principal grant <service-name> <role> --remove`，随后复核命令列表。撤回不终止已执行的任务。

## 可信服务授权与撤回

仅向受控设备分配可信角色。先用 `node scripts/mcp-scopes.mjs <service-name> <入口文件>` 检查同版本的实例。对于已有 CLI 模式的账号，`trustedPreview.added` 列出只追加可信开关后新开放的命令，`expanded` 列出已可见、将改用完整业务参数的插件命令。预览不修改授权。

以下是给一个已在 MCP 名单中、没有其他角色的测试服务 `desktop-reader` 分配权限的例子。使用本机 owner 执行，按需调整业务清单。

```sh
astra auth role add desktop-business
astra auth role grant desktop-business mcp.cli mcp.trusted music.get bili.get steam.library lol.stats douyin.sync
astra auth principal grant desktop-reader desktop-business
```

撤回整个角色用 `astra auth principal grant desktop-reader desktop-business --remove`。只收回该角色的可信开关用 `astra auth role revoke desktop-business mcp.trusted`，这会影响共享该角色的所有账号。复核其他角色是否仍有同一个开关。下一次请求会重新计算权限，已发现的命令在子进程执行前还会复查模式、命令来源及授权。撤回不会撤销已发生的写入。

- 可信业务权限由本机 owner 通过角色单独授予，与 `--service-read` 的只读审批分开。关闭只读共享不能撤回可信授权。可信权限跟随命令名，升级后对满足条件的正式签名版本继续有效。更新前应核对命令行为和依赖。
- 开发包与早期预览包不参与可信委托。只接受已校验来源、版本和依赖的正式包。停用、撤销及版本不兼容检查继续生效。通配符不能代替插件精确授权。直接传入服务令牌执行普通 CLI 也不会进入可信模式。
- 单曲或单视频下载与后台批处理不同。需要本机 owner 建单、恢复或运行后台进程的路径仍受原限制，包括通过 `music get` 传入整张专辑。GitHub 沿用公开查询规则。管理令牌、登录凭据和插件的操作留给本机。
- 核心命令另行授权。不要把数据库写入、任意 SQL 或广泛通配权限授予普通客户端。需要完全隔离的客户端应使用不同账号。
- 离线验证可在构建后执行 `node scripts/verify-mcp-trusted.mjs <已验签完整包的插件目录>`。脚本使用临时数据库、真实插件、进程内 MCP 传输和 CLI 子进程，结束时清理测试实例。

## 普通模式的插件查询审批

启用插件后，本机 owner 还要单独批准具体包及其依赖。只有宿主已审核的查询才可共享。服务角色必须持有完整的命令 scope，`*`、`bili.*` 和 `mcp.cli` 都不能代替它。插件审批作用于本实例，请同时核对其他 service 的已有角色。

以 `bili` 为例，先在本机用 owner 文件令牌预览。核对包版本、来源、依赖与服务可读范围后，填入本次的 `planDigest` 再执行第二条命令。

```sh
astra plugin install bili --service-read allow --dry-run
astra plugin install bili --service-read allow --accept-plan "本次预览返回的 planDigest"
```

离线部署时两条命令都带上同一份 `--offline <签名目录>`。对 `douyin` 与 `github` 分别预览和确认。`--preset full` 只补缺包，不会重新审批已装插件。已有相同版本可以按上例重新审批，更新版本时用 `plugin update`。撤销时把 `allow` 改为 `deny` 再预览与确认。主包或依赖变化时，只有[个人使用](plugins.md#个人使用)中的兼容更新可以续用已有审批。回滚不会恢复已撤销的授权。`astra plugin list` 可查看各包的 `active` 和 `serviceRead`。

假设一个已列入允许名单的 service 只有下列十条精确命令权限，且三个插件都已启用并获批。最后一列额外授予字面值 `mcp.cli`。

| 授权范围 | 受限模式可见数 | CLI 模式可见数 |
| --- | ---: | ---: |
| `version` | 1 | 1 |
| `bili.history.stats`、`bili.history.search` | 2 | 2 |
| `github.library`、`github.discover`、`github.monitor` | 3 | 3 |
| `douyin.likes`、`douyin.collects`、`douyin.folders`、`douyin.lists` | 0 | 4 |
| 合计 | 6 | 10 |

受限目录明确纳入了 GitHub 三条查询，另外允许插件提供的两条 B 站历史查询。抖音四条个人列表查询只在 CLI 模式开放。撤回 `mcp.cli` 后只余六条。若尚未批准任何插件，则这组权限只能看见 `version`。

## 只读诊断

使用与目标发行版同版本的源码目录和已安装的 npm 依赖，在服务对应的实例环境运行 `node scripts/mcp-scopes.mjs <service-name> [入口文件]`。默认读取 `dist/astra.mjs`，也接受可信的版本目录内的 `astra.mjs`。使用现有本机 owner 文件令牌，请勿设置 `ASTRA_TOKEN`。确认 `ASTRA_HOME`、数据库与插件存储和服务相同。脚本只读数据库和命令清单，不运行插件、不改授权、不更新令牌使用时间。

- `mode` 标识受限、CLI 或可信模式。`allowlist` 使用本次环境里的 `ASTRA_MCP_PRINCIPAL` 做逗号分隔的精确匹配。若为 `excluded`，`visible` 为空。未提供名单时返回 `unknown`，`visible` 仅表示角色和插件策略允许的目录。
- `visible` 列出可发现的命令。`missing` 只列当前模式下可以授权但缺少权限的命令，不能直接拿去批量授权。
- `excluded` 按原因列出本机限制 `localOnly`、未批准 `approvalRequired`、模式限制 `restrictedMode`、缺精确权限 `exactGrantRequired`、缺普通权限 `missingGrant`、服务未列入名单 `serviceNotListed` 和已授权但当前不存在的命令 `notPresent`。结合 `plugins.disabled` 与 `plugins.blocked` 排查停用或损坏。

脚本不连接 MCP 服务，不能判断客户端实际使用的证书、令牌或第三方会话是否有效。上线后用对应客户端检查 `astra_help`、`astra_run version` 和实际查询，并核对越权拒绝。

## 两个工具

- astra_help 用空参数查领域，query 搜命令名和简介，offset 每页十条。完整命令名返回可用选项。
- astra_run 接收 command 和字符串数组 args。例如 `{"command":"music search","args":["晴天","--limit","3"]}`。示例要求相应插件已经批准并精确授权。结果和子进程输出上限各 2 MiB，子进程超时 105 秒。CLI 模式可另传 stdin 文本，最多 65536 字符，args 最多 512 项，合计最多 256 KiB。MCP 固定返回 JSON，显示选项 --table 和 --pretty 不改变输出。查帮助用 astra_help。文件路径相对于服务容器，使用已有挂载。长任务优先使用各命令的后台模式。

## Windows

Node 24 运行 deploy/windows-mcp.mjs。相邻文件 host.txt 存 NAS 地址，cert.pem 存经可信通道核对的 NAS 公共证书（SAN 为 astra-mcp），token.dpapi 保存当前 Windows 用户用 ConvertFrom-SecureString 加密的令牌。客户端使用 stdio，网络段使用 HTTPS，无本机监听。证书轮换时同步更新 cert.pem。令牌和私钥均不入仓库。

## 排查记录

认证成功但资产统计为零时，比较两个主体的可见范围。相同 PostgreSQL 并不意味着相同数据权限。验收时分别检查未认证拒绝、工具列表、数据库连通、数据范围、带中文参数搜索和越权拒绝。

历史归档只读客户端使用独立 service 与令牌。批准 B 站插件后，只需按需授予精确的 `bili.history.stats`、`bili.history.search`。通配符不能替代这些显式授权，归档同步仅限 owner。

对仅支持 HTTP 请求分流的受信任映射，可显式设置 ASTRA_MCP_TLS_UPGRADE=1。客户端使用 /mcp 的 WebSocket 二进制消息承载 TLS 1.2 或更高版本，随后仍验证服务证书，携带令牌的 POST 只能在 TLS 内完成。普通 HTTPS 客户端无需切换。禁用时只接受直接 HTTPS。

部署时将 deploy/kura-agent.mjs 与 Windows 桥接文件放在一起。使用本地 Kura 映射时 host.txt 填 127.0.0.1，其他地址沿用直接 HTTPS。两端使用不同的服务账号，不共享令牌。每次更换服务入口后重启 MCP，分别核对版本、查询结果与未授权命令。
