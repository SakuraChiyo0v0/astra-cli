import { defineDomain } from '../core/domain.ts'
import { xianyuCommands } from './commands.ts'

export const domain = defineDomain({
  name: 'xianyu',
  commands: xianyuCommands,
})
