import { defineDomain } from '../core/domain.ts'
import { epicCommands } from './commands.ts'

export const domain = defineDomain({
  name: 'epic',
  commands: epicCommands,
})
