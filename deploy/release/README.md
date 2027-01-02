# NAS 签发和发布 Astra CLI

自 2.8.0 起，CLI 发布使用独立的 Ed25519 密钥。用独立可信渠道确认维护者给出的指纹，再核对 scripts/cli-root.ts 和 deploy/upgrade.mjs。旧的 CLI 发行物仍按其对应版本核验。插件索引从 stable-15 起用 src/core/plugins/plugin-root.ts，旧批次仍用 src/core/plugins/preview-root.ts。本次切换没有旧密钥的交叉签名，首次升级不能只依赖下载包内的公钥。

## 边界

NAS 管理员在宿主执行固定入口，不经普通 MCP 连接开放签名。脚本需要 Python 3.11、cryptography、systemd-creds、Docker。只安装经过核对的代码到 /usr/local/sbin/astra-release，属主 root，权限 700。受保护的 /var/lib/astra-release 目录权限 700，其中 public.json 固定 keyId 与 spki，issuer.cred 是以 astra-cli 为凭据名绑定主机和 TPM 的加密 PKCS#8 密钥。不要用此目录分发密钥。操作前备份已签记录。系统更新、TPM 清除或主板更换前应确认恢复副本可用。

签名只读标准输入，拒绝版本、摘要、项目或文件集合不匹配的请求。每版只签一份清单，重试返回原记录。签名进程通过 systemd 获取临时凭据，无网络、无项目代码。发布命令在 Hermes 的临时裸仓通过已有 GitHub SSH 身份推送指定标签，无需将 Windows 凭据放入 NAS。发布前固定检查远端 master、GitHub CI、签名、清单和升级器。GitHub Actions 仍负责再次构建、试装、验签和发布。

## 每次发版

1. 更新版本和升级基线、发布工作流、变更说明。核对改动后执行 npm ci 和 npm run check，再按 CI 的 fetch-stable 和 release 脚本在干净目录重复构建。以二进制保存原始 JSON 输出，保留尾部 LF。比较两次归档和 SHA256SUMS。独立核对清单中的插件批次、仓库、版本和四个文件摘要。
2. 将公开清单传给 NAS。以下 sign 命令中的摘要取自核对过的清单。不要从未经审核的待签请求自动取值。返回文件用 scripts/verify-release.mjs 验签。把原签名归档，并将清单和签名一起提交到 release 目录。不要提交凭据或本地任务记录。
3. PR 合入并通过 master 的 CI 后，使用完整合并提交号依次预演和发布。发布只推送新标签，拒绝覆盖已有标签。长任务通过 systemd-run 启动，保留退出码。若标签已存在，检查现有工作流，不要重复发布。

```sh
astra-release sign "$VERSION" "$REVIEWED_SHA256" < cli-payload.json > release-signature.json
astra-release preflight "$VERSION" "$MASTER_SHA"
astra-release publish "$VERSION" "$MASTER_SHA"
```

4. 检查 Release 公开、标签和主分支一致。重新下载五项资产，运行 node scripts/verify-release.mjs assets assets/release-signature.json。NAS 的 history.jsonl 记录已成功提交的操作，GitHub Actions 记录最终发布状态。
