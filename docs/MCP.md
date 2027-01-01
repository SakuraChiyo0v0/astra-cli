# Astra MCP

从 2.7.0 起，Astra 只供个人使用。**配对设备可以用本机所有者的全部公开业务和管理命令**，包括写入、删除、账号管理和配对其他设备。只配对你本人控制的设备。每台设备用独立令牌，可单独断开。

## 命令清单和百度网盘

`astra_help` 不传 query 时列出领域和总数。用 `query: "*"` 分页读取全部公开命令，继续传回返回值中的 next 作为 offset，直到没有 next。完整命令名可查用法和参数。

[百度任务适配器](../deploy/panbatch/README.md)提供分享转存、下载与续跑。命令由宿主登记，任务在 NAS 执行。普通网盘文件操作仍使用 cloud 插件。

## 服务端

在同一实例运行 `astra auth owner-token` 初始化本机令牌，已有令牌时沿用。令牌保存在 `ASTRA_HOME/token`，不要交给客户端。用文件所有者身份启动 `astra mcp serve`，服务与 CLI 共用实例目录、数据库和需要的媒体挂载。

| 环境变量 | 值 |
| --- | --- |
| `ASTRA_MCP_CERT`、`ASTRA_MCP_KEY` | HTTPS 证书和私钥的 PEM 文件路径 |
| `ASTRA_MCP_PRINCIPAL` | 逗号分隔的设备名，如 `desktop,laptop`。也可填 `@paired` 接受所有已配对设备。两种写法都必须使用对应的已配对令牌 |
| `ASTRA_MCP_HOST`、`ASTRA_MCP_PORT` | 默认监听 `127.0.0.1` 的 `9120` 端口。容器只向可信内网映射 |

使用 HTTPS Streamable HTTP，路径为 `/mcp`，只接受带 Bearer 凭据的 POST。更新程序或环境变量后重启独立 MCP 进程。增减配对无需重启。旧 worker 继续使用原版本。

## 从旧版迁移

新版忽略旧角色、命令授权、旧配对和插件共享审批。旧数据留在库中供查档和回退。旧 Bot、用户、未配对的服务以及同名设备的其他令牌均不能接入。**逐台确认属于自己的设备后再沿用令牌**。曾经提供给第三方的令牌应停用。

```sh
astra mcp devices
astra mcp pair laptop --reuse 12ab34cd
astra mcp pair laptop --reuse 12ab34cd --yes
```

把 `laptop` 和 `12ab34cd` 换成 `mcp devices` 显示的设备名与 8 位 `tokenId`。只接受同名设备的有效令牌。原令牌、有效期和客户端配置保持不变。此处需要的是编号，切勿传入令牌原文。升级器不会自动配对。

## 首次配对

```sh
astra mcp pair laptop
astra mcp pair laptop --days 90 --yes
```

不带 `--yes` 只预览。设备名用 2 到 32 位小写字母、数字、连字符或下划线，首位用字母或数字。新令牌默认有效 90 天，可指定 1 到 3650 天。服务端使用精确名单时，先把设备名列入名单。

将 `data.tokenFile` 对应私密文件中的令牌安全导入客户端。文件位于实例目录，导入后可删除交付文件。不要将令牌粘到命令行或聊天里。丢失令牌时断开再重新配对。

## 核对与断开

- 客户端只注册 `astra_help` 和 `astra_run` 两个工具。`astra_help` 传空对象返回领域与命令总数，用 `query` 搜关键词、`offset` 翻页，每页 10 条。输入完整命令名可看全部参数。
- 不知道命令名时，可用中文短句。装有对应插件时，“我收藏了哪些世界”优先列出 `vr favorites`，“最近去过的地图”优先列出 `vrcx visits`，“GitHub 收藏”优先列出 `github library`。要找写操作，可带上“添加”“移除”“同步”等动作。搜索只列候选，排序不保证命令只读。执行前按完整命令名核对参数和确认要求。
- “我在 VRChat 一共收藏了多少个世界？”可先查 `astra_help`。支持 `--count` 时用 `vr favorites --type world --count`，仅在成功且 `complete: true` 时报告 `uniqueTotal`。去掉 `--count` 查看列表。`total` 保留收藏记录数。VR 2.2/2.3 自动翻页，含普通及 VRC+ 地图，需按完整列表的 `favoriteId` 去重。
- VR 插件 2.1.2 的 `vr favorites --type world` 只读取一页。可报告本次返回多少条，无法据此确认账号总数。分组 `count` 缺失时会补零，不要把它们求和当作总数，也不要据此判断某个世界未收藏。
- 调用 `astra_run`，传 `{"command":"auth whoami"}`，应看到 `identity.kind` 为 `owner`，`mcp.service` 是对应设备。审计记录保留设备名。
- 目录只排除隐藏命令和 `mcp serve`。新插件启用后自动可见。缺命令时比对 `version`、`plugin list`、`plugin doctor` 和确切命令的帮助。服务与 CLI 应指向同一实例、版本和插件目录。
- 用 `astra mcp unpair laptop` 核对目标，`astra mcp unpair laptop --yes` 解除绑定并撤销令牌。下次请求返回 HTTP 401，已启动任务保持原状态。可用 `astra mcp devices` 查看历史令牌状态。

## 执行命令

```json
{"command":"music search","args":["关键词","--limit","3"]}
```

`args` 按 CLI 参数分项传入。命令自身的参数校验、写入确认、插件签名、数据库表读取授权、上游登录和执行节点绑定继续生效。文件路径按服务容器的挂载解释。设备令牌不能当作 CLI 的 `ASTRA_TOKEN` 直接使用。

返回 JSON。用 `astra_help` 查帮助，`--table` 和 `--pretty` 不影响协议。`stdin` 最多 65536 个字符，`args` 最多 512 项，单项最多 32768 个字符，总计最多 256 KiB。子进程超时 105 秒，输出和响应各限制为 2 MiB。写操作超时后先核对结果，长任务用命令自带的后台模式。

## Windows

Node 24 运行 deploy/windows-mcp.mjs。相邻文件 host.txt 存 NAS 地址，cert.pem 存经可信通道核对的 NAS 公共证书（SAN 为 astra-mcp），token.dpapi 保存当前 Windows 用户用 ConvertFrom-SecureString 加密的令牌。客户端使用 stdio，网络段使用 HTTPS，无本机监听。证书轮换时同步更新 cert.pem。令牌和私钥均不入仓库。
