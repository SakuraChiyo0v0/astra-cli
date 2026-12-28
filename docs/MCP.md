# Astra MCP

运行 `astra mcp serve`，用 HTTPS 提供无状态 Streamable HTTP，路径为 `/mcp`。仅支持 POST。使用同一 ASTRA_HOME、网络和媒体挂载，设置 ASTRA_MCP_CERT、ASTRA_MCP_KEY（PEM 文件路径）和 ASTRA_MCP_PRINCIPAL（允许的 service 名，多个名字用英文逗号分开，逐个精确匹配）。默认监听回环地址的 9120 端口，可用 ASTRA_MCP_HOST 和 ASTRA_MCP_PORT 指定。容器只映射到可信内网，不转发到公网。CLI 升级后重启独立 MCP 服务以加载新版本，原有 worker 保持原版本。

## 访问控制

服务启动沿用本机认证。为客户端创建独立 service 和角色，按需授予精确命令 scope，签发独立令牌，客户端用 Bearer 请求头发送。吊销用 `astra auth token revoke <id前缀>`。不向客户端分发 owner 令牌。

服务每次验证身份，取角色与 src/core/mcp-policy.ts 的交集，子进程再用调用者令牌走一遍 CLI 的路由和鉴权。默认受限模式按命令和参数清单开放。单独授予 assets.read-owner 才允许 service 通过 lib stats、lib find、lib where 读本机 owner 的资产，不含其他主体私有记录。任务仍按发起人隔离。

## CLI 模式

为可信 service 单独建立一个角色，显式授予 `mcp.cli` 和需要的精确命令 scope。只有字面值 `mcp.cli` 才启用 CLI 模式。它本身不给任何业务权限，通配符也不能代替这个开关。每次请求重新计算可见范围。启用后已授予命令的所有 CLI 参数都可使用，原先只能按默认目录下载的命令也会接受输出路径。授权全部命令等同于授予管理能力，包含更改角色、重发凭据、删除、数据库写入和恢复。仅限受信任的个人客户端。避免在聊天、日志或持久化配置中输入凭据。

在源码目录运行 `node scripts/mcp-scopes.mjs <service-name> [入口文件]`，用待部署构建的公开命令与当前主体比对。默认入口是 dist/astra.mjs。该脚本只列出缺少的 scope，不调整授权。升级后对新增项逐条复核。隐藏 worker、兼容别名和负责监听的 mcp serve 不属于 RPC 命令。

部署时先创建未绑定的角色，核对 scope 后用 `astra auth principal grant <service-name> <role>` 单独绑定。保留之前的受限角色。撤回用 `astra auth principal grant <service-name> <role> --remove`，随后复核命令列表。撤回不终止已执行的任务。

## 两个工具

- astra_help 用空参数查领域，query 搜命令名和简介，offset 每页十条。完整命令名返回可用选项。
- astra_run 接收 command 和字符串数组 args。例如 `{"command":"music search","args":["晴天","--limit","3"]}`。get 可能下载和写库，超时后先核对状态。结果和子进程输出上限各 2 MiB，子进程超时 105 秒。CLI 模式可另传 stdin 文本，最多 65536 字符，args 最多 512 项，合计最多 256 KiB。MCP 固定返回 JSON，显示选项 --table 和 --pretty 不改变输出。查帮助用 astra_help。文件路径相对于服务容器，使用已有挂载。长任务优先使用各命令的后台模式。

## Windows

Node 24 运行 deploy/windows-mcp.mjs。相邻文件 host.txt 存 NAS 地址，cert.pem 存经可信通道核对的 NAS 公共证书（SAN 为 astra-mcp），token.dpapi 保存当前 Windows 用户用 ConvertFrom-SecureString 加密的令牌。客户端使用 stdio，网络段使用 HTTPS，无本机监听。证书轮换时同步更新 cert.pem。令牌和私钥均不入仓库。

## 排查记录

认证成功但资产统计为零时，比较两个主体的可见范围。相同 PostgreSQL 并不意味着相同数据权限。验收时分别检查未认证拒绝、工具列表、数据库连通、数据范围、带中文参数搜索和越权拒绝。

历史归档只读客户端使用独立 service 与令牌。授予 mcp.cli 和所需的精确 bili.history.stats、bili.history.search。通配符不能替代这些显式授权，归档同步仅限 owner。

对仅支持 HTTP 请求分流的受信任映射，可显式设置 ASTRA_MCP_TLS_UPGRADE=1。客户端使用 /mcp 的 WebSocket 二进制消息承载 TLS 1.2 或更高版本，随后仍验证服务证书，携带令牌的 POST 只能在 TLS 内完成。普通 HTTPS 客户端无需切换。禁用时只接受直接 HTTPS。

部署时将 deploy/kura-agent.mjs 与 Windows 桥接文件放在一起。使用本地 Kura 映射时 host.txt 填 127.0.0.1，其他地址沿用直接 HTTPS。两端使用不同的服务账号，不共享令牌。每次更换服务入口后重启 MCP，分别核对版本、查询结果与未授权命令。
