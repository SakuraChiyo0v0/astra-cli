import { defineDomain } from '../core/domain.ts'
import { beatsaverCommands } from './commands.ts'

export const domain = defineDomain({
  name: 'beatsaver',
  commands: beatsaverCommands,
})
