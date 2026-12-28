# GitHub

默认使用官方 GitHub CLI，先用 `gh auth status` 核对账号。只有 Astra owner 可调用本机 gh。将公开用户名写入 `<ASTRA_HOME>/github-public-user` 后，改用匿名公开接口，不读取 gh 凭据。两种模式按访问方式和 GitHub 用户 ID 分库内记录，每条命令联网核对身份。公开模式受匿名请求额度限制，无法读取 Dependabot。

MCP 服务主体需要精确的 `github.library`、`github.discover`、`github.monitor` 授权，只能使用公开模式。设备推荐强制预览，依赖 owner 已同步的快照。设备不能发送通知、写推荐历史或管理订阅。

## 收藏与发现

```sh
astra github library sync
astra github library 自部署 影音图片
astra github library --days 30 --limit 10
astra github discover --preview
astra github discover "topic:vrchat" --limit 3
astra github discover history
```

同步翻完 Star 所有页才替换快照。检索不区分大小写，多个词都要匹配，范围包括仓库名、原简介、语言、主题和规则分类。天数按快照中的推送时间计算。私有收藏也可能写入本地库，请保护数据库与备份。

发现会刷新快照。默认轮换公开收藏的高频主题，缺少主题时从热门项目开始。也可直接给 GitHub 仓库搜索条件。每个查询从近 90 天有推送的公开、未归档、非 Fork 仓库中取最多 50 个候选，按主题重合度、语言和 Star 数排序。按仓库 ID 排除已收藏和推荐过的项目。预览不记历史。正式推荐支持 `--notify`，通知全失败时不记历史。

## 订阅

```sh
astra github watch add owner/repo
astra github watch add owner/repo --event issue
astra github watch add username --event author
astra github watch list
astra github watch run
astra github watch remove owner/repo --event issue
```

事件可选 release（默认）、commit（默认分支）、issue、pr 和 author（用户公开事件）。仅在 Astra 保存订阅，不改变 GitHub Watch 或 Follow。添加时只建基线，运行时以最新记录为起点，读到既有 ID 即停止，最多三页 300 条。只检查新增记录，不覆盖评论和状态编辑。事件接口本身有延迟和历史窗口，重写历史或列表重排可能漏报或重报。

每次 run 都会推进成功项游标，包括不带通知参数的运行。指定 `--notify` 时每项最多发送前 8 条摘要，全部渠道失败则保留原游标。不要并发轮询同一订阅。

## 巡检和定时

```sh
astra github monitor
astra github monitor owner/repo owner/fork
astra schedule add github-watch --disabled --every 6h --cmd "github watch run --notify"
astra schedule add github-picks --disabled --every 24h --cmd "github discover --limit 3 --notify"
astra schedule add github-ci --disabled --every 6h --cmd "github monitor --notify"
```

默认检查自己最近推送的 3 个仓库。按默认分支最近 50 次运行中每个工作流的最新状态判断 CI，最多展开 3 个异常运行的失败步骤。另列最多 100 条未关闭的 Dependabot 告警，Fork 比对双方默认分支。未授权或请求失败看 `unavailable` 和 `warnings`，空 CI 列表只说明采样范围内无运行。巡检只在显式要求通知且异常摘要变化时推送。

定时示例需要另行启用 Astra 的 schedule tick。使用前检查 `astra notify providers`，确认目标受众允许接收私有仓库信息。通知发往所有已配置渠道，任一送达即视为成功。默认不开启任务或通知。
