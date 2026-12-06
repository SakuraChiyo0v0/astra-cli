import { defineDomain } from '../core/domain.ts'
import { boothCommands } from './commands.ts'

export const domain = defineDomain({
  name: 'booth',
  commands: boothCommands,
})
