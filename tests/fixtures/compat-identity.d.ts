// 固定的 0.93.0 对照组仍会读取这两个属性。只允许读取为 undefined，不能赋权。
import '../../src/core/identity.ts'
declare module '../../src/core/identity.ts' {
  interface Identity {
    readonly readPublicGithub?: never
    readonly readBiliHistory?: never
  }
}
