# astra

给 AI 调用的个人能力 CLI。一条命令办完一件事，stdout 永远只有一个 JSON。

目标场景：NAS 上的 Hermes 收到飞书消息"下一首晴天"，调 `astra music get 晴天 周杰伦`，把结果回给你；
你说"这个视频离线存一下"，它调 `astra bili get <链接>`。

**不依赖常驻进程**。默认状态在一个目录里的 SQLite；要换 PostgreSQL 用 `astra db use`。

## 从哪里开始

Astra 2.0 的主程序提供身份、配置、数据库、资产库、任务、调度、MCP 和插件管理。全新核心有 77 条公开命令。[独立插件仓](https://github.com/SakuraChiyo0v0/astra-plugins)提供 27 个业务插件和 1 个共享库，完整安装共 417 条公开命令。

1. 从[正式发行页](https://github.com/SakuraChiyo0v0/astra-cli/releases)选择精简包或带离线插件的完整包。需要 Node.js 24 以上。先按[验签与升级](docs/release-assets.md)核对五份资产，安装到独立的程序目录和状态目录。
2. 已有官方 0.93.0 实例用完整包升级。保留原令牌、数据库和 0.93.0 执行器，先预览再确认。安装新的宿主版本时不要直接覆盖旧入口。
3. 在已初始化的本机实例中运行 `astra plugin search`、`astra plugin install bili --dry-run`。检查来源、依赖和权限，执行 `astra plugin install bili --accept-plan <planDigest>`，再运行 `astra help bili`。暂停用 `astra plugin disable bili`，重新启用用 `astra plugin enable bili`。

详见[插件管理与开发](docs/plugins.md)、[共享任务](docs/domain-jobs.md)、[外部 CLI 适配](docs/external.md)和 [MCP 授权](docs/MCP.md)。下面的业务示例假设安装了对应插件。部分命令还需要登录、外部工具或自有数据目录。

| 能力 | 插件及公开命令数 |
|---|---|
| 媒体和图文 | `music` 54、`bili` 44、`media` 8、`comic` 8、`jm` 13、`novel` 13、`pixiv` 14、`douyin` 14 |
| 游戏与社区 | `vr` 32、`steam` 18、`epic` 5、`beatsaver` 3、`lol` 8、`heybox` 9、`hupu` 8、`x` 13 |
| 文件与设备 | `cloud` 10、`quark` 15、`device` 4、`model` 7、`archive` 1 |
| 个人工具 | [`github`](docs/github.md) 11、`mail` 7、`llm` 7、`booth` 4、`xianyu` 9、`weather` 1 |
| 共享库 | `bili-media` 负责分 P 和画质选择，不增加 CLI 命令 |

**代理**：`proxy.url` / `include` / `exclude` 按域名决定哪些请求走代理，
Steam 这类被墙的域名走代理，B 站和网易云保持直连（它们对代理 IP 更敏感）。
注意 `proxy.include` **留空表示全部走代理**，与"谁都不走"相反。

### 邮箱

```sh
printf %s "$CODE" | astra mail login qq 123456@qq.com   # 授权码走 stdin，不是登录密码
astra mail code                        # 最近 10 分钟最新一封的验证码
astra mail code --wait 120             # 蹲新邮件，来一封立刻返回（两步验证用）
astra mail list --limit 15 --table     # 最近邮件 + 抽到的码
astra mail doctor                      # 连通性 / 封数 / 最新一封时间
```

只读：全部用 `BODY.PEEK[]` 取信，不会把邮件标成已读；不发信、不删信。
没有「验证码 / 激活码 / one-time code」这类迹象的邮件直接跳过——促销信里的商品 id、
告警里的年份也是 6 位数字，按形状硬抽只会给出错码。

### 音乐

```sh
astra music get 晴天 周杰伦          # 拿得准就下完，拿不准返回候选
astra music get wy:186016           # 用候选里的 ref
astra music get <专辑/歌单/歌手链接>  # 自动开后台任务
astra music daily --download        # 今日推荐全下
astra music subscribe add playlist:3778678 --every 6h   # 订阅追更
astra music have --low              # 哪些音质还能更好
astra music retag                   # 按当前规则重排已下好的歌（先预览，确认后才动）
astra music cloud --all              # 我的音乐云盘：文件列表 + 容量
astra music cloud sync --dry-run     # 整盘批量下载（已在库跳过）先看数量
astra music cloud rm <id...>         # 删云盘歌曲（先预览，凭令牌才真删）
astra music cloud upload 文件.mp3    # 上传到音乐云盘（md5 判重）
astra music cloud put 任意文件.zip    # 伪装成音频当网盘用（fetch 取回，校验 sha256）
astra music cloud fetch <songId> --out 取回路径
```

伪装存储有单文件上限：实测 55MB 可传、60MB 起被网易云拒（`409 音频解析失败`），按 ≤50MB 规划。

取音质是**三条路线择优**：官方账号通道（VIP 能拿 24bit/Hi-Res）→ 洛雪音源（网易云）→ 酷我同曲。
音质只信实测字节，不信档位名；写法按采样率 > 位深 > 码率比较。

落盘规则改过好几轮（合作曲归主艺术家、群星合辑归到 `合辑/`），这些改动只对新下载生效。
`music retag` 把它们补到存量文件上：**默认只预览**，返回"哪些要搬、搬去哪"和一次性令牌，
带 `--confirm` 才真动手。有冲突（目标被占、两首歌算出同一路径）就整批拒绝，
写标签前后比对音频哈希，同名 `.lrc` 跟着走。

云盘（我的音乐网盘）存的是自己上传的文件，song id 和普通网易云歌曲一样，所以下载后照样按
`歌手/专辑` 落盘、写标签和歌词。列表必须走 `/weapi/v1/cloud/get` 并带 `csrf_token`——
用 `/api/` 前缀时上游会忽略 offset，永远只回前 10 条。

### B 站

```sh
astra bili get BV17x411w7KC --page 3     # 单个分 P
astra bili get <链接> --audio-only        # 只要音频
astra bili bulk fav:123456 --limit 20    # 收藏夹批量
astra bili info <链接> --probe            # 看实际能拿到什么画质
astra bili subtitle <链接>                # 字幕转 srt
astra bili danmaku <链接>                 # 弹幕转 ASS
astra bili popular --limit 10             # 综合热门
astra bili weekly                          # 每周必看
```

### 媒体处理

对**已下载到本地**的文件加工，不联网：

```sh
astra media info <文件>                    # 时长 / 编码 / 分辨率 / 码率 / 帧率
astra media audio <视频> --format mp3      # 抽音轨
astra media cut <文件> --start 10 --duration 5   # 裁剪
astra media transcode <文件> --width 720   # 转码 / 改分辨率
astra media thumbnail <视频> --at 30       # 截一帧当封面
```

输出路径**绝不会等于输入**——这是硬约束，`--overwrite` 也绕不过。默认不覆盖已存在的文件。

DASH 的音视频是**分开的两个流**，下完用 ffmpeg 合并 —— 所以 B 站能力需要 ffmpeg（音乐那边不需要）。

### 漫画

```sh
astra comic search 葬送的芙莉莲          # Komiic + 拷贝漫画一起搜，繁简通用
astra comic info <作品名|链接>           # 分组（单行本 / 单话 / 连载 / 翻译组）与章节
astra comic get <链接> --group 单行本 --range 1-3 --cbz
astra comic job <任务id> --wait 600
astra comic job resume <任务id>          # 限流 / 额度用完后接着下，只补缺的页
astra comic doctor                       # 目录、各源连通、Komiic 剩余额度
```

落盘看 `comic.dir` / `ASTRA_COMIC_DIR`：`<作品>/<分组>/<第01卷>/001.jpg`。
Komiic 匿名每天约 300 张、要走代理；拷贝漫画不限量但只能直连，请求太密会被限流约 1 小时。

### JM 本子

```sh
astra jm search 关键词
astra jm search 全彩 --scope tag      # site / work / author / tag / actor
astra jm info 123456
astra jm get 123456                 # 整本（多话自动开后台任务）
astra jm get 123456 --chapter 3     # 只下一话
astra jm get 123456 --wait          # 多话也当场下完
astra jm job <任务id> --wait 600     # 看 / 等后台任务
astra jm jobs --active
astra jm subscribe add 123456 --every 24   # 追更连载
astra jm subscribe run              # 给 cron：只跑到点的订阅
astra jm doctor
```

纯 TS 实现移动端 API，不依赖本机其它下载容器。解混淆用 ffmpeg（与 B 站共用）。
落盘看 `jm.dir` / `ASTRA_JM_DIR`。截断的图不会留在目录里，下完按 `jm:<本子>_c<话>_p<页>` 登记进资产库。
搜索多条结果时 `data.status` 是 `ambiguous`，只给候选不替人挑。订阅建好时把现有的话记为基线，之后只补新话。

### Steam

只做对"AI 代替我"有实际意义的两类：**愿望单**和**库存**。商店查询、评测、成就没做，那些自己看更合适。

```sh
astra steam auth set-user 7656xxxxxxxxxxxxx   # 设置默认 SteamID64
astra steam wishlist --sort discount          # 愿望单：名字、价格、折扣、加入日期
astra steam wishlist --no-details             # 只要 appid，快（不查商店）
astra steam inventory --app 730               # CS2 库存
astra steam me                                # 玩家资料（需要 Web API key）
astra steam doctor                            # 网络 / 代理 / 凭据自检
```

愿望单的 appid 列表**不需要 key**，只要账号的"游戏详情"是公开的。
补名字和价格要查 `store.steampowered.com`，那个域名必须走代理。
`steamcommunity.com`（库存）也走代理 —— 库存接口对共享代理 IP 限流很严，会 429。

### BeatSaver

Beat Saber 地图查询：`id` 就是游戏里输入的那个码。数据来自 BeatSaver 公开 API（vr-s.net 只是它的前端），
免登录、无人机验证。只做查询，不做下载/上传/账号写操作。

```sh
astra beatsaver search <歌名>        # 按歌名搜，返回码清单（--sort Rating|Latest）
astra beatsaver latest               # 最新上传的地图
astra beatsaver info <码>            # 单张详情
```

### Epic

只读查询自己的 Epic 游戏库：**买 Steam 前先查一遍，避免 Epic 送过、Steam 又买一份**。
不做领取、不下单、不改账号任何写操作。

```sh
astra epic auth                      # 授权状态 + 授权链接（浏览器登录一次）
astra epic login <code|重定向URL>     # 用授权码换 token，存 <ASTRA_HOME>/epic.json（600）
astra epic library --search 关键词     # 我有哪些游戏 + 时长（--table 看表）
astra epic free                      # 本周免费游戏（免登录）
astra epic logout                    # 清本地凭证
```

端点与公开 launcher client 取自 Legendary（第三方 Epic 启动器），不依赖其运行时。
`library` 的时长走 Epic 的 playtime 接口，取不到时留空、不影响列库。

### 闲鱼

只读采集自己的闲鱼消息（会话 / 消息 / 按月趋势），不做发消息、擦亮、下架这类写操作。

```sh
astra xianyu sync                          # 触发一次采集（限速，约 195 个会话 10 分钟）
astra xianyu sync --pages 3                # 每个会话多翻几页
astra xianyu stats --days 7                # 最近 7 天消息总量
astra xianyu sessions --limit 20 --q 相机   # 会话列表，可按昵称/最近消息过滤
astra xianyu messages --session <cid>       # 某会话的消息
astra xianyu monthly --months 12           # 按月消息量（给趋势图用）
```

采集需要 `secrets/xianyu.json`（cookie），实现是 `/opt/data/scripts/xianyu_collect.py`；
日常增量交给 cron，不需要手动跑。数据落在 PG 的 `xianyu.*` schema。

## 输出约定

stdout 只有一个 JSON，进度和诊断走 stderr：

```jsonc
{ "ok": true, "data": { "status": "downloaded", "quality": "24bit", "downgraded": false }, "warnings": [] }
{ "ok": false, "error": { "code": "NO_SOURCE", "message": "...", "hint": "下一步该做什么", "retryable": false } }
```

`error.hint` 直接告诉 AI 下一步做什么。`retryable: true` 表示稍后重试可能成功。
退出码：0 成功 / 2 参数错 / 3 需要配置或登录 / 4 没找到 / 5 上游或网络 / 130 取消。

`data.status` 的常见值：`downloaded` / `already_have` / `ambiguous`（附 candidates）/ `job_started`。

## 数据目录

| | 默认 | 覆盖 |
|-|-|-|
| 状态（配置、会话、音源、任务日志；没配 `db-url` 时曲库与任务也在这里的 `astra.db`） | `~/.astra` | `ASTRA_HOME` |
| 音乐 | `<ASTRA_HOME>/music` | `ASTRA_MUSIC_DIR` 或 `astra config set music.dir` |
| 视频 | `<ASTRA_HOME>/video` | `ASTRA_VIDEO_DIR` 或 `astra config set bili.dir` |

需要登录的能力（私人歌单、日推、B 站高画质）各自存一份会话文件，权限 600：
`netease-session.json` / `bili-session.json`。两者都是扫码登录，二维码出 PNG。
Steam 的凭据（Web API key + SteamID64）同样权限 600，存在 `steam-credentials.json`。

音源脚本不进仓库：`astra music source add <文件>` 导入，导入前会试加载。

## 开发

需要 Node.js 24 以上。媒体测试还需 FFmpeg。

```sh
npm ci
npm run build
npm run astra -- help
npm run check
```

`node src/main.ts help` 和 `node dist/astra.mjs help` 默认只加载核心。`npm run build:compat` 用于旧版回归，输出单独放在 `.data/build/compat`。正式打包会核对输入清单，阻止旧业务实现和专用运行库进入核心。升级一个已部署实例请使用经过签名的发行包。
部署见 [部署手册](deploy/部署手册.md)（照着做）与 [架构说明](deploy/README.md)；
Hermes 用的 skill 在 [skills/music/SKILL.md](skills/music/SKILL.md)、[skills/bili/SKILL.md](skills/bili/SKILL.md)、
[skills/comic/SKILL.md](skills/comic/SKILL.md)、[skills/lib/SKILL.md](skills/lib/SKILL.md)、
[skills/steam/SKILL.md](skills/steam/SKILL.md) 和 [skills/vrchat/SKILL.md](skills/vrchat/SKILL.md)。

## 目录

```
src/main.ts          入口与路由
src/core/            公共服务、数据库、资产、任务、认证、配置
src/core/plugins/    注册、依赖解析、签名校验、调度绑定、SDK
src/auth/            主体与令牌管理
src/schedule/        调度管理
tests/fixtures/      业务回归夹具与旧版登记表
scripts/             构建、跨仓验证与发行校验
deploy/              安装升级器和部署手册
docs/                协议、操作指南和归档
```

## 设计取向

1. **一条命令办完一件事**：按用户意图切命令，不按上游 API 切
2. **拿不准就返回候选，不替用户选**：版本判断（翻唱 / Live / 伴奏）用真实搜索结果兜底
3. **只信实测**：音质看字节、时长看文件头、B 站画质看服务端实际给的
4. **宁可没有，也不给错的**：逐字歌词时长对不上就放弃；下错歌比不下更糟
5. **长任务不占住 AI**：批量走后台任务，命令立刻返回 job id

## 开发新能力

新业务放在 [astra-plugins](https://github.com/SakuraChiyo0v0/astra-plugins)。主仓已移除 27 个旧业务目录。[兼容性测试](docs/compat-tests.md)按固定提交与补丁离线重建对照文件。现有旧版任务使用迁移时保留、逐文件核验的 0.93.0 发行物。加插件无需修改主仓业务登记表。
