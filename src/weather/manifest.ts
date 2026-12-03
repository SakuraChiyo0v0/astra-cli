import { defineDomain } from '../core/domain.ts'
import { weatherCommands } from './commands.ts'

export const domain = defineDomain({
  name: 'weather',
  commands: weatherCommands,
})
