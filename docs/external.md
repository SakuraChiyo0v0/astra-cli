# 可选的本机外部 CLI 适配器

Astra 默认不加载第三方 CLI。唯一审核过的映射是 `astra bili-ext search <关键词> [--page 1] [--limit 10]`，用于匿名搜索公开视频。原生 `astra bili` 的登录、收藏、任务和查询仍由原生插件负责。两个前缀互不替换。外部入口只认本机令牌文件对应的 owner，环境变量令牌和 MCP 即使有通配权限也不能调用。

## 固定版本与实际协议

本次试点采用 [jackwener/bilibili-cli](https://github.com/jackwener/bilibili-cli) 的 [PyPI 0.6.2](https://pypi.org/project/bilibili-cli/0.6.2/)，Apache-2.0，Python ≥ 3.10。Astra 不打包上游程序，不自动安装或更新依赖。在 Windows、CPython 3.14.6 上核对过帮助与匿名搜索。Linux 使用相同的受限参数和独立进程组，仍需在目标机验证具体 Python 依赖与网络。

- 输入为一个长度 1–200 的非空关键词。拒绝控制字符、前导短横线和未登记的参数。页码 1–1000，条数 1–20，均为十进制正整数。
- 映射只构造 `["search", 关键词, "--type", "video", "--page", 页码, "--max", 条数, "--json"]`。上游默认类型不是视频，必须明确传入 `video`。
- 已实测 `天文`、第 1 页、2 条。上游返回单个 UTF-8 JSON，要求 `ok=true`、`schema_version="1"`、`data` 为不超过请求条数的数组。每项只保留 `id`、`bvid`、`title`、`author`、`play`、`duration`。两个标识须相同且为有效形状的 BV 号，播放量须为非负安全整数。
- Astra 返回 `{ok:true,data:{count,items}}`。搜索关键词会发送给上游，可出现在本机进程参数中。请勿把凭据用作关键词。

## 在本机审核后启用

仅为可信工具提供此接口。与 Astra 同一系统账号运行的程序仍可能访问该账号的文件。依赖目录、解释器、标准库与 Astra 数据目录均应由受信任账号控制。需要运行不受信任程序时，请先使用独立低权限账号或隔离容器。

1. 准备一个仓库外的专用空目录，以下命令在该目录执行。示例假设相邻的 `../astra-cli` 是已执行 `npm ci` 的对应版本源码。使用所需的 CPython 与 Node 24 或 26。请显式设置 `ASTRA_HOME` 指向已配置本机 owner 的目标实例，保持 `ASTRA_TOKEN` 未设置。整个准备目录留在原位，不提交任何本机路径、二进制或绑定文件。
2. 从上游版本页取得 `bilibili_cli-0.6.2-py3-none-any.whl`，核对 SHA-256 为 `185b5df16262415c830a74216ca9c4a74df0e63cf542537444fb295a236a9f5d`。另从 [qrcode-terminal 0.8](https://pypi.org/project/qrcode-terminal/0.8/) 取得 `qrcode-terminal-0.8.tar.gz`。这些依赖用于上游 CLI 启动，不启用扫码命令。
3. 审查依赖后放入空的 `vendor`。这是本次验证的示例。上游包使用了部分未完整声明的依赖，故显式列出。这里通过 `uv` 限制为预构建 wheel，未运行源码包安装脚本。若目标平台缺少可用 wheel，保持禁用。

```sh
uv --no-config pip install --target vendor --no-build --python python --default-index https://pypi.org/simple --exclude-newer 2026-12-28 ./bilibili_cli-0.6.2-py3-none-any.whl bilibili-api-python==17.2.0 Pillow==13.0.0 PyJWT==2.15.1 beautifulsoup4==4.15.0 brotli==1.2.1 APScheduler==3.11.4
```

4. 检查 `qrcode-terminal` 的两个 Python 源文件。核对无误后用下面这段 Python 写入依赖目录。它只读取指定文件，不解包其他路径。

```python
from pathlib import Path
import hashlib, tarfile

archive = Path("qrcode-terminal-0.8.tar.gz")
if hashlib.sha256(archive.read_bytes()).hexdigest() != "1e2b69e662b9346e98dd95983033e9d43cff0643d8afda12605f515428e666c0":
    raise ValueError("qrcode-terminal checksum")
dest = Path("vendor/qrcode_terminal")
dest.mkdir()
with tarfile.open(archive) as package:
    for name in ["__init__.py", "qrcode_terminal.py"]:
        (dest / name).write_bytes(package.extractfile("qrcode-terminal-0.8/qrcode_terminal/" + name).read())
```

5. 生成待审描述。命令中的 `python` 必须与构建依赖时一致。运行后检查本地 `bili-ext.review.json` 中的真实绝对路径、平台、版本、解释器与 wheel 摘要、依赖目录摘要。代码不会自动批准。

```sh
node --input-type=module -e "import {realpathSync,writeFileSync} from 'node:fs';import {reviewBiliBinding} from '../astra-cli/src/core/plugins/external.ts';const [python,wheel,libraries]=process.argv.slice(1).map(p=>realpathSync.native(p));const manifest=reviewBiliBinding({python,wheel,libraries});writeFileSync('bili-ext.review.json',JSON.stringify(manifest,null,2),{flag:'wx',mode:0o600})" "$(python -I -B -c 'import sys;print(sys.executable)')" ./bilibili_cli-0.6.2-py3-none-any.whl ./vendor
```

6. 确认本机审核通过后，再手动执行下列命令。已有绑定不会被覆盖。Linux 上要求文件归当前账号所有，组和其他账号无访问权限。Windows 请限制绑定目录访问权限。

```sh
node --input-type=module -e "import {mkdirSync,copyFileSync,constants} from 'node:fs';import {join} from 'node:path';const dst=join(process.env.ASTRA_HOME,'external');mkdirSync(dst,{recursive:true,mode:0o700});copyFileSync('bili-ext.review.json',join(dst,'bili-ext.json'),constants.COPYFILE_EXCL)"
astra help bili-ext
astra bili-ext search "天文" --limit 2
```

移走 `<ASTRA_HOME>/external/bili-ext.json` 后，下次 CLI 调用即隐藏入口。升级或移动任何文件后须重新审核并替换绑定。上游 CLI 版本变化还需要修改宿主审核的版本、摘要和结果映射。不要把审批文件放入公共插件包，也不要用重命名脚本或 shell 包装器替代 CPython。

## 运行边界与排错

- 每次查询前重新核验真实绝对路径、常规文件、执行权限和 SHA-256，依赖树同时覆盖相对路径与内容。目录上限为 8,192 项、256 MiB、32 层。禁止符号链接、Windows 批处理及 UNC 入口。缺文件、版本不符、文件变动或无效绑定返回 `PLUGIN_INTEGRITY`。
- CPython 以 `-I -B -S -X utf8` 启动，使用宿主固定引导。工作目录、用户目录、缓存和临时目录每次隔离。无 stdin，无 shell，不继承 Astra 环境变量、PATH、代理密钥、浏览器参数和登录态。
- 每个宿主进程最多两个并发查询。子进程运行限时 30 秒，stdout 2 MiB、stderr 64 KiB。Linux 使用独立进程组，Windows 在上游代码加载前先加入关闭即终止的 Job Object。权限不足时停止执行。
- 超时、取消、输出超限、异常退出或协议错误分别返回 `PLUGIN_TIMEOUT`、`CANCELLED`、`PLUGIN_OUTPUT_LIMIT`、`PLUGIN_EXIT`、`PLUGIN_PROTOCOL`。失败审计只记适配器、版本和错误码，不保存关键词、原始输出或诊断文本。失败不会切换到其他提供方。
- 在主仓运行 `node --test tests/plugin-external.test.ts` 可离线复测参数、环境、输出、进程树、审批和 MCP 边界。测试夹具不需要真实上游包或登录。

## 离线验证宿主与插件组合

对纯核心构建和同一版本的全量插件产物，按来源选择其中一条命令。临时目录可省略。

```sh
node scripts/verify-profiles.mjs ./host/astra.mjs ./packages/index.json ./scratch
node scripts/verify-profiles.mjs ./host/astra.mjs --offline ./signed-packages ./scratch
```

脚本分别创建纯核心、仅 BeatSaver、全量、NAS、桌面和损坏档案，检查启用状态、依赖、公开命令、参数与失败隔离。损坏模拟只作用于测试副本。静态发现必须零业务入口加载，查询插件的参数校验作为实际加载的对照。脚本拦截宿主网络调用，临时 owner 在每组结束时吊销。旧的 BeatSaver 单包预览没有全量预设，不能作为本次组合验收的通过证据。

使用 `--offline` 时，脚本额外复制完整的临时安装档案，模拟 Weather 入口内容发生变化、本地记录与新内容一致的情况。`signedIntegrity` 要求宿主依照签名索引拦截该包、从帮助中移除它，且其他插件和原始档案均保持可用。该检查针对带逐文件摘要的新格式索引。

全量档案的 `packageReads` 按命令列出实际读取过哪些包。`manifest` 表示 `plugin.json`，`commands` 表示 `commands.json`。做完整性校验可能需要读取 `dist/index.mjs` 的字节并计算摘要，对应 `entryBytes`。模块加载探针单独统计动态导入次数 `entryImports`。因此 `help` 可以读取全部已装包的文件，但业务入口的导入次数必须为零。

| 检查命令 | 可读取的包 | 业务入口导入 |
| --- | --- | --- |
| `version`、`auth whoami` | 无 | 0 |
| `weather --help` | `weather` | 0 |
| `bili info --help` | `bili`、`bili-media` | 0 |
| `beatsaver search " "` | `beatsaver` | 实际导入并在参数校验阶段拒绝空白关键词 |

### 启动性能复测

在同一台机器上使用同一个 Node 版本，尽量避免同时构建、下载和运行其他测试。旧入口应为原版完整 CLI，新入口为纯核心。按实际包来源选择一条命令。样本只包含时间、内存和版本信息，不包含命令响应正文。

```sh
node scripts/bench-profiles.mjs ./old/astra.mjs ./host/astra.mjs ./packages/index.json ./scratch > startup-local.json
node scripts/bench-profiles.mjs ./old/astra.mjs ./host/astra.mjs --offline ./signed-packages ./scratch > startup-signed.json
```

两端分别初始化隔离的本地 SQLite 与 owner。新版使用 `full` 预设。每条命令各记录一次安装后的首次启动，不清系统文件缓存。然后预热 5 轮，交替启动独立进程采样 50 轮，测 `version`、`help` 和 `auth whoami`。`observations` 保存每次的墙钟耗时和峰值常驻内存。`summary` 使用最近秩法统计正式样本的 p50 与 p95。任一命令的 p95 增量超过旧值的 15% 与 30 ms 中较大者，正式验收会保留 JSON 并返回非零状态。可追加 `--warmup 1 --samples 4` 做流程冒烟，短样本不能证明性能达标。
