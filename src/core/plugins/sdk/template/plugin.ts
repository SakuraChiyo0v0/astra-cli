import { definePlugin } from '../../sdk/index.ts'

export default definePlugin([{
  name: 'greet', summary: '返回本机问候', usage: 'astra greet', maxArgs: 0,
  async run({ principal }) { return { data: { greeting: 'hello ' + principal.kind } } },
}])
