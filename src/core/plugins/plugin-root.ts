import { PREVIEW_ROOT } from './preview-root.ts'

// 首个 NAS 签发的正式批次为 15。公钥随 CLI 发行，不从网络索引加载。
export const PLUGIN_ROOT = Object.freeze({
  keyId: '2d4c90ac3cdd940a91599ea299fb3255d97c100be9a09603a3360993438009a2',
  spki: 'MCowBQYDK2VwAyEApPxoSW5LREjIL+PJXEwSpynTBFNfm92gY1WfWGmQ3wY=',
})

export function pluginIssuer(channel: 'preview' | 'stable', sequence: number) {
  return sequence >= (channel === 'stable' ? 15 : 3) ? PLUGIN_ROOT : PREVIEW_ROOT
}
