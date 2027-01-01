# 百度网盘后台任务

从 Windows 等个人客户端调用现有 Astra MCP。Astra CLI 与 MCP 共用 baidu 命令组。任务通过 Astra 实例目录下的本地套接字交给 Hermes，下载到 NAS。客户端无需安装 Python 或保存网盘凭据。仅安装 Astra 宿主不会创建下载环境。

## 使用

`astra_help` 传 `query="百度网盘"`，也可以查命令全名。以下字段用于 `astra_run`。

| command | args | stdin |
|---|---|---|
| baidu check | [] | 空 |
| baidu fetch | ["demo","素材包","--dedup"] | 分享文本，含链接与提取码 |
| baidu save | ["archive","待选素材"] | 分享文本，暂不下载 |
| baidu download | ["archive"] | 转存完成后开始下载 |
| baidu list | [] | 空 |
| baidu status | ["demo"] | 空 |
| baidu files | ["demo","--offset","0"] | 每页 50 条，按 next 继续，--failed 查看错误 |
| baidu resume | ["demo"] | 续跑中断任务 |

在服务端也可用 `astra baidu fetch demo 素材包 --dedup < share.txt`。每个新任务使用独立任务名和目录。只处理获准访问的分享。不接收登录凭据。重复分享和目标目录会被拒绝。网盘目标为根目录下的同名目录，NAS 目标见 destination。

目录按项转存，散文件每批最多 50 项。支持拆分部分超限错误，不绕过容量和单文件限制。默认保留同内容的多个路径，按长度与网盘摘要复用本地文件。--dedup 仅将相同摘要和长度的第一份加入下载清单，网盘副本不删除。重试从已生成的清单继续，不同步后续分享变更。运行状态看 running、stage 和 errors。saved 表示仅转存结束，complete 表示清单落盘结束，已有文件按大小和断点标记检查，不提供整库逐字节验证。其他客户端的下载队列不参与协调。

## 适配器部署

适用于个人 Linux NAS，依赖 systemd 和 Docker。示例单元假定 Astra 容器和 Hermes 容器共享同一 Astra 实例目录，运行 UID 一致。按部署环境核对 socket 单元中的实际挂载路径和 UID、服务单元中的容器名，以及以下依赖。

1. Hermes 中使用已有的 hermes 用户、Python 3 和 requests。确认 /opt/data/.local/bin/BaiduPCS-Go 已登录，具备分享转存权限。带通配符的路径需要已授权的 Astra cloud 插件。下载使用 /opt/data/bin/nas_heavy.py 排队。NAS 下载根目录应挂载在 /host-root 下。可通过服务单元的 docker exec -e PANBATCH_DIRECTORY=... 指定宿主目录，默认 /volume1/VRChat。
2. 备份旧文件。将 panbatch、panbatch.py、astra-pan.py 安装到 Hermes 的 /opt/data/bin，属主为运行用户，权限 700。可选将 panbatch 链接到该用户的 PATH。用 python3 -B test_panbatch.py 在本目录运行模拟测试。
3. 将本目录的两个单元部署到宿主 /etc/systemd/system。核对路径后执行 systemctl daemon-reload 和 systemctl enable --now astra-pan.socket。仅启动本地套接字，按请求运行固定适配器。
4. 重载含新命令的 Astra MCP。查 baidu check、baidu list 及已有任务。若旧版适配器只支持五条命令，需要同步升级这三个脚本。任务配置、清单和断点保存在 Hermes 持久用户目录。容器重启后用 resume 恢复。

不将任务记录、登录材料或部署环境文件打入公开仓库。
