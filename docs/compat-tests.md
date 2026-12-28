# 旧业务兼容回归

`src/domains.ts` 只登记 `auth` 和 `schedule`。业务开发和发行在独立插件仓库进行。主仓保留 0.93.0 的测试对照，用来核对命令、配置、数据访问和任务迁移。普通安装、精简宿主构建和单独的核心类型检查都不需要旧域源码。

```sh
npm ci
npm run typecheck:core
npm run build
```

## 全量检查

`npm run check` 保留完整类型检查、构建和全部测试。`npm run typecheck`、`npm test`、`npm run build:compat`、`npm run build:pilot` 和默认的 `npm run pack:beatsaver` 会按需准备旧域。正常完整克隆中可直接运行，全程只读取本地 Git 对象。单独运行兼容测试前先执行 `npm run compat:prepare`。

```sh
npm run check
```

脚本锁定 0.93.0 的提交 `165ad2b04a8d25990ebf2a9e93cc2a042eaa321d`，提取限定的 27 个业务目录。先核对原始 225 个文件的路径和字节，再用 `tests/fixtures/compat-093.patch` 保留 BeatSaver、Bilibili、音乐、夸克和 Steam 共 10 个文件的兼容改动。随后只重写旧域对 `src/core` 的 469 处相对导入，再校验最终 227 个文件的摘要。夹具不依赖转发文件，不运行旧版本安装脚本。

生成目录是 `tests/legacy`，已由 Git 忽略。已有目录会逐文件复核。若多出文件、摘要不符或含链接，脚本会停止并保留原状。请先核对、备份，再将整个目录移出项目后重试。不要把测试树、目录里的历史默认值或本地身份当作发行内容。

## 浅克隆或无 Git 历史的源码目录

准备兼容测试需要 Git 和 Node.js 24 或更高版本。脚本不会自动联网。缺少固定提交时，可在核实 `origin` 为官方主仓后手动补取该提交。

```sh
git fetch --no-tags origin 165ad2b04a8d25990ebf2a9e93cc2a042eaa321d
npm run compat:prepare
```

断网使用时，在有完整历史的可信主仓导出源码归档。

```sh
git archive --format=tar --output=astra-093-source.tar 165ad2b04a8d25990ebf2a9e93cc2a042eaa321d
```

把文件带到测试机，在主仓源码目录显式导入一次。支持本地 `.tar` 和 `.tar.gz`，解压上限 16 MiB，仍会核对相同的内容摘要。导入成功后，同一份缓存可以直接用于后续检查。

```sh
npm run compat:prepare -- --archive ./astra-093-source.tar
npm run check
```

## 与旧任务执行器的关系

兼容夹具只能用于测试。`build:compat` 生成的是当前宿主与旧业务实现的组合。已绑定旧任务的实例仍需保留原始官方 `releases/0.93.0`、入口备份和迁移记录。`scripts/verify-retain.mjs` 使用独立锁定的原始二进制发行包核验旧任务，不能用上述源码归档或兼容构建替代。
