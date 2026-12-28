import { defineDomain } from '../core/domain.ts'
import { beatsaverCommands } from './commands.ts'
import { pluginContext } from '../core/plugins/context.ts'

export const domain = defineDomain({
  name: 'beatsaver',
  replaceable: true,
  commands: beatsaverCommands.map(({ run, ...spec }) => ({
    ...spec, run: ctx => run(pluginContext(ctx, ['http'])),
  })),
})
