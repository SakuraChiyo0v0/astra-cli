# Astra MCP

运行 `astra mcp serve`，用 HTTPS 提供无状态 Streamable HTTP，路径为 `/mcp`。仅支持 POST。使用同一 ASTRA_HOME、网络和媒体挂载，设置 ASTRA_MCP_CERT、ASTRA_MCP_KEY（PEM 文件路径）和 ASTRA_MCP_PRINCIPAL（允许的 service 名，多个名字用英文逗号分开，逐个精确匹配）。默认监听回环地址的 9120 端口，可用 ASTRA_MCP_HOST 和 ASTRA_MCP_PORT 指定。容器只映射到可信内网，不转发到公网。CLI 升级后重启独立 MCP 服务以加载新版本，原有 worker 保持原版本。

## 访问控制

服务启动沿用本机认证。为客户端创建独立 service 和角色，按需授予精确命令 scope，签发独立令牌，客户端用 Bearer 请求头发送。吊销用 `astra auth token revoke <id前缀>`。不向客户端分发 owner 令牌。

服务每次验证身份，取角色与 src/core/mcp-policy.ts 的交集，子进程再用调用者令牌走一遍 CLI 的路由和鉴权。默认受限模式按命令和参数清单开放。单独授予 assets.read-owner 才允许 service 通过 lib stats、lib find、lib where 读本机 owner 的资产，不含其他主体私有记录。任务仍按发起人隔离。

## CLI 模式

为可信 service 单独建立一个角色，显式授予 `mcp.cli` 和需要的精确命令 scope。只有字面值 `mcp.cli` 才启用 CLI 模式。它本身不给任何业务权限，通配符也不能代替这个开关。每次请求重新计算可见范围。CLI 模式会放宽受限目录与参数清单，保留命令路由、主体身份、本机限制和写参数检查。通配符可能开放敏感的核心管理能力，应只授权用到的命令。避免在聊天、日志或持久化配置中输入凭据。

隐藏 worker、兼容别名、`mcp serve` 和标记为 `localOnly` 的命令不属于 RPC 目录。插件管理、外部 CLI 适配器和只允许本机处理的旧任务都不能由服务调用。插件拒绝 `--download`、`--out`、`--notify`、`--force`、`--apply`、`--save`、`--upload` 和 `--sync` 等写参数。使用 `astra_help` 查看可用参数，`astra_run` 不接受 `--help` 或 `-h`。

部署时先创建未绑定的角色，核对 scope 后用 `astra auth principal grant <service-name> <role>` 单独绑定。保留之前的受限角色。撤回用 `astra auth principal grant <service-name> <role> --remove`，随后复核命令列表。撤回不终止已执行的任务。

## 2.0 插件查询审批

启用插件后，本机 owner 还要单独批准具体包及其依赖。只有宿主已审核的查询才可共享。服务角色必须持有完整的命令 scope，`*`、`bili.*` 和 `mcp.cli` 都不能代替它。插件审批作用于本实例，请同时核对其他 service 的已有角色。

以 `bili` 为例，先在本机用 owner 文件令牌预览。核对包版本、来源、依赖与服务可读范围后，填入本次的 `planDigest` 再执行第二条命令。

```sh
astra plugin install bili --service-read allow --dry-run
astra plugin install bili --service-read allow --accept-plan "本次预览返回的 planDigest"
```

离线部署时两条命令都带上同一份 `--offline <签名目录>`。对 `douyin` 与 `github` 分别预览和确认。`--preset full` 只补缺包，不会重新审批已装插件。已有相同版本可以按上例重新审批，更新版本时用 `plugin update`。撤销时把 `allow` 改为 `deny` 再预览与确认。升级或依赖摘要变化后要复核审批，回滚不会恢复已撤销的授权。`astra plugin list` 可查看各包的 `active` 和 `serviceRead`。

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

- `mode` 标识受限或 CLI 模式。`allowlist` 使用本次环境里的 `ASTRA_MCP_PRINCIPAL` 做逗号分隔的精确匹配。若为 `excluded`，`visible` 为空。未提供名单时返回 `unknown`，`visible` 仅表示角色和插件策略允许的目录。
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
