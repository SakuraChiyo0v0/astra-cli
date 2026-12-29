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

## GitHub 收藏列表

仅本机 owner 使用已登录的 gh。公开模式、MCP 设备和机器人都不能使用这两个命令。

```sh
astra github library lists --table
astra github library organize --preview --table
astra github library organize --preview --plan plan.json
astra github library organize --apply --plan plan.json
```

不带方案时，按仓库名、简介和主题生成候选。主分类使用 AI、开发与部署、实用软件、影音阅读、游戏与 VR。SakuraRepo 单独保留为手动维护的个人项目集合。已知旧分类折叠到对应大类，其他已有列表沿用原名。无法判断时显示「待分类」。

细分标签保留在 `data.items[].tags`，可以用 `astra github library 影音阅读 哔哩哔哩` 组合搜索。检索使用本地快照的规则标签，实际列表成员以 `astra github library lists` 为准。合并列表后请重新生成方案，旧方案中的显式名称仍可能重建旧列表。

查看 JSON 的 `data.items` 获取判断依据，取 `data.plan` 保存为独立的 UTF-8 JSON 文件。草稿默认全部暂缓。逐个核实主分类，仅将同意的项目改为 `"hold":false`。例如在 PowerShell 7 中可以运行以下命令生成新草稿。

```powershell
$result = astra github library organize --preview | ConvertFrom-Json
if ($result.ok) { $result.data.plan | ConvertTo-Json -Depth 8 | Out-File -NoClobber -Encoding utf8 plan.json }
```

文件包含 `account`（GitHub 登录名）和 `items`。每项包含 GraphQL 仓库节点 `id`、完整仓库名 `repo`、列表名 `primary` 和布尔值 `hold`。可只选部分仓库，不在方案内的不会处理。方案可能含私有仓库名称，应保留在本地。

先核对带方案预览的 `create`（将创建的公开列表）、`add`、`keep` 和 `hold`，再显式执行。仅管理列表，不改 Star。写入需 gh 的 `user` 权限，这也允许修改个人资料。授权不足时不会自动扩权。

每批临写前重新读取归属并保留原列表，不处理暂缓、私有或已归档项目。执行期间请避免同时编辑同一仓库的列表。GitHub 没有批量事务，写入失败时已完成的部分可能保留。重新预览原方案，核实差异后可继续执行。完成后再次预览，应看到 `add` 为零。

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
astra github monitor --all
astra github monitor --all --table
astra schedule add github-watch --disabled --every 6h --cmd "github watch run --notify"
astra schedule add github-picks --disabled --every 24h --cmd "github discover --limit 3 --notify"
astra schedule add github-ci --disabled --every 6h --cmd "github monitor --notify"
```

默认检查最近推送的 3 个仓库，`--limit` 可取 1 至 10。指定仓库时最多 10 个。`--all` 以每页 100 个仓库遍历当前账号拥有的可见仓库，包括 Fork 和归档库，不能和仓库名或 `--limit` 混用。公开模式只查公开仓库。全量巡检建议在已登录 gh 的本地 CLI 上运行，匿名 API 配额和 MCP 超时可能限制扫描范围。枚举仓库失败时整条命令报错，单仓失败会保留其他结果，限流后停止新请求。

### 如何看健康报告

默认 JSON 的 `data.report` 给出仓库总数、失败数、归档数、最新提交有默认分支运行的仓库数、落后上游数、CI 和依赖告警状态分布。`priorities` 统计发现条数，同一仓库可有多条。`findings` 按下列优先级排列，`--table` 直接显示摘要与清单。

| 优先级 | 含义 |
|---|---|
| P1 | 当前提交的工作流失败，或检出高危、严重依赖告警 |
| P2 | 缺少检查、未覆盖当前提交、依赖告警关闭或无权读取、其他告警、巡检失败 |
| P3 | 工作流用途待确认、空仓库、公开模式限制、Fork 差距等参考信息 |

逐仓证据见 `data.items`。每个仓库读取默认分支最新 SHA、工作流定义及最近 50 次默认分支运行。每个工作流保留最新一次，只有活动工作流且 SHA 一致的记录才计入当前结果。历史失败不触发新告警，过期成功不计为通过。按名称和文件路径推断用途，不能证明任务内部实际执行了测试。

- `coverage.state` 区分空仓库、无工作流、全部停用、从未运行、仅其他分支或标签运行、旧提交、部分覆盖、进行中、失败、取消等未通过状态和成功。仅有辅助任务通过时为 `auxiliary_only`。没有默认分支记录时，`otherRun` 展示最近一次其他运行及 SHA 是否匹配。采样有截断时 `truncated=true`，不能推断更早的历史。
- `dependabot` 区分已关闭、归档、权限不足、需要登录、限流、未知、无告警和存在告警。只有成功读取且列表为空才是 `clear`，最多取 100 条未关闭告警。读取失败详见 `unavailable`。Fork 比较双方默认分支，落后数量不代表必须同步。
- 巡检默认不推送。显式加 `--notify` 时仍仅通知发生变化的当前工作流失败、依赖告警和上游差距，最多展开 3 个失败运行的步骤。覆盖缺口不会产生额外通知。

定时示例需要另行启用 Astra 的 schedule tick。使用前检查 `astra notify providers`，确认目标受众允许接收私有仓库信息。通知发往所有已配置渠道，任一送达即视为成功。默认不开启任务或通知。
