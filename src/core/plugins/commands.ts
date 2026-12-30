import type { Command, OptionSpec } from '../command.ts'
import type { Host } from './runtime.ts'

const mutation = {
  'dry-run': { type: 'boolean', description: '只预览变更与计划摘要' },
  'accept-plan': { type: 'string', description: '确认已核对的计划摘要' },
} satisfies Record<string, OptionSpec>
const distribution = {
  'service-read': { type: 'string', valueName: 'allow|deny', description: '只对本次插件与依赖组合开放或关闭审核过的服务查询，仍需逐条授权' },
  offline: { type: 'string', valueName: '目录', description: '从离线目录读取签名索引和包，使用与在线相同的校验' },
} satisfies Record<string, OptionSpec>

export function management(host: Host): Command[] {
  function command(action: string, params: string, summary: string, count: number,
    options?: Record<string, OptionSpec>, max = count): Command {
    const name = action === 'pair' ? 'mcp pair' : 'plugin ' + action
    return {
      name, summary, usage: ('astra ' + name + ' ' + params).trim(),
      minArgs: count, maxArgs: max, options, localOnly: true,
      async run(ctx) {
        const { manage } = await import('./manage.ts')
        return manage(action, ctx, host)
      },
    }
  }
  return [
    command('pair', '<设备名> [owner|public|personal|execute|off]', '配对设备、查看状态或断开。owner 可用本机全部业务及管理命令', 1, {
      ...mutation,
      only: { type: 'string', description: '按逗号指定本次设备的完整命令范围，执行用途必填' },
      days: { type: 'string', description: '设备令牌有效天数，默认 90 天，范围 1–3650' },
    }, 2),
    command('access', '<服务名> [owner|public|personal|execute|off]', '查看或调整设备权限。owner 可用本机全部业务及管理命令', 1, {
      ...mutation, only:{type:'string',description:'诊断或限定精确命令，如 bili.history.search,github.library；执行模式必填'},
    }, 2),
    command('new', '<id> [--assistant public|personal|execute]', '在当前可信插件源码仓创建插件，默认不对助手声明命令', 1, {
      assistant: {type:'string',description:'为示例命令声明一种助手用途，仅在正式签名和授权生效后开放'},
    }),
    command('dev', '<id> [--fixture 名称] [-- 命令与参数]', '在当前可信插件仓用模拟服务直接试跑源码', 1, {
      fixture: {type:'string',description:'插件 fixtures 下的 JSON 文件名，不带扩展名'},
    }, 512),
    command('test', '<id>', '在当前可信插件仓校验构建并运行对应测试', 1),
    command('trust', '[official|strict]', '查看信任设置。official 信任官方原生插件以本机权限运行并续用兼容的共享，strict 恢复逐包确认', 0, undefined, 1),
    command('list', '', '列出本机独立插件、开关和阻塞原因', 0),
    command('info', '<id>', '查看已安装包的命令、权限、来源和依赖', 1),
    command('search', '[关键词]', '搜索官方签名索引或指定的本地索引', 0, {offline:distribution.offline}, 1),
    command('doctor', '[id]', '校验注册库、包摘要、兼容性和依赖', 0, {
      migration: { type: 'boolean', description: '核对切换前的活动任务和调度摘要，不输出参数或身份' },
    }, 1),
    command('install', '<id>[@版本] | --preset <名称>', '从官方签名源或指定的本地索引安装插件', 0, {
      ...mutation, ...distribution,
      preset: { type: 'string', description: '安装一组预设，不改变已安装项' },
      disabled: { type: 'boolean', description: '仅安装，不启用' },
      'replace-legacy': { type: 'boolean', description: '显式替换可迁移的旧领域，需核准计划' },
      'retain-legacy': { type: 'string', valueName:'0.93.0', description:'迁移全量档案，验证并保留已停止任务的原执行器' },
    }, 1),
    command('enable', '<id>', '启用已安装的插件', 1, mutation),
    command('disable', '<id>', '停止接受该插件的新调用，保留包和数据', 1, mutation),
    command('update', '<id>[@版本]', '升级指定插件，保留开关', 1, { ...mutation, ...distribution }),
    command('remove', '<id>', '移除插件引用，保留数据和历史包', 1, mutation),
    command('rollback', '<id> --to <版本>', '回退至本机已验证的历史版本', 1, {
      ...mutation, to: { type: 'string', description: '本机历史版本' },
    }),
  ]
}
