/**
 * 命令清单的运行时注册表。
 *
 * 为什么不在 `auth doctor` 里直接 import main.ts 的数组：main 会 import 各域命令，
 * 包括 auth 自己，形成环。改成 main 启动时把「怎么拿全量清单」塞进来，需要看清单的命令来要。
 *
 * main 从同一份静态描述和插件状态生成可见清单。仅读取清单时不加载旧域与独立包入口。
 */
import type { Command } from './command.ts'

let loader: () => Promise<Command[]> = async () => []

export function setCommandRegistry(load: () => Promise<Command[]>): void {
  loader = load
}

/** 供本机权限预览复用当前命令描述，避免再实现一份可见性规则。 */
export function commandPool() { return loader() }

export async function getCommandRegistry(): Promise<Array<{ name: string; hidden?: boolean }>> {
  return (await loader()).map((c) => ({ name: c.name, ...(c.hidden ? { hidden: true } : {}) }))
}
