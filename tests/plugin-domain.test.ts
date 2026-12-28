import test from 'node:test'
import assert from 'node:assert/strict'
import { manifestSchema, commandsSchema, validateCommands } from '../src/core/plugins/format.ts'
import { verifyEntry } from '../src/core/plugins/package.ts'
const domain={schemaVersion:1,id:'media',kind:'native',apiVersion:1,version:'1.0.0',requires:{node:'>=24',astra:'>=2.0.0 <3'},capabilities:['domain'],hooks:['domain'],dependencies:{},optionalDependencies:{device:'^1.0.0'},entry:'dist/index.mjs',commands:'commands.json'}
const cmd={path:['show'],summary:'查看',handler:'run0',usage:'astra media show',options:{}}
test('SDK 1.2 仅审核过的业务域可用 domain 工厂，可选依赖不覆盖硬依赖',()=>{
 const meta=manifestSchema.parse(domain)
 const commands=commandsSchema.parse([cmd])
 validateCommands('media',commands,meta)
 for(const change of [{id:'unknown'},{hooks:[]},{capabilities:['domain','jobs']},{dependencies:{device:'^1.0.0'}},{optionalDependencies:{media:'*'}}]){
  assert.throws(()=>{const m=manifestSchema.parse({...domain,...change});validateCommands(m.id,commandsSchema.parse([{...cmd,usage:'astra '+m.id+' show'}]),m)})
 }
 verifyEntry(Buffer.from('export default {domain(){throw new Error("never activate on install")}}'),commands,meta)
 assert.throws(()=>verifyEntry(Buffer.from('export default {handlers:{run0(){}}}'),commands,meta))
})
test('第三方命令不能自注册隐藏入口、服务授权或原生宿主能力',()=>{
 const plain=manifestSchema.parse({...domain,id:'sample',capabilities:[],hooks:[],optionalDependencies:undefined})
 for(const change of [{hidden:true},{localOnly:false},{path:['_worker']}]){
  assert.throws(()=>validateCommands('sample',commandsSchema.parse([{...cmd,usage:'astra sample '+(change.path||cmd.path)[0],...change}]),plain))
 }
 assert.throws(()=>validateCommands('sample',commandsSchema.parse([{...cmd,usage:'astra sample show'}]),manifestSchema.parse({...plain,capabilities:['domain']})))
})
