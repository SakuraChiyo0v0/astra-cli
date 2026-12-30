/** 复用运行时清单生成命令快照，避免循环加载入口。 */
import type { Command } from './command.ts'

let loader: () => Promise<Command[]> = async () => []

export function setCommandRegistry(load: () => Promise<Command[]>): void {
  loader = load
}

export async function getCommandRegistry(): Promise<Array<{ name: string; hidden?: boolean }>> {
  return (await loader()).map((c) => ({ name: c.name, ...(c.hidden ? { hidden: true } : {}) }))
}
