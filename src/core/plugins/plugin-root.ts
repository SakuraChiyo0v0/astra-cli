import { PREVIEW_ROOT } from './preview-root.ts'

// 首个 NAS 签发的正式批次为 15。公钥随 CLI 发行，不从网络索引加载。
export const PLUGIN_ROOT = Object.freeze({
  keyId: 'b065168a2c5b552d8ea63b9e1c622a7ff5351f242281e5a9e3d709222c8adf75',
  spki: 'MCowBQYDK2VwAyEAPFH3gDH4Z/USd58/P9wrqlYXcHt4y67Fsfc9CCvMc+w=',
})

export function pluginIssuer(channel: 'preview' | 'stable', sequence: number) {
  return sequence >= (channel === 'stable' ? 15 : 3) ? PLUGIN_ROOT : PREVIEW_ROOT
}
