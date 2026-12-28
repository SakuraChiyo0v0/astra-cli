import { hash } from './format.ts'
import type { Body, Installed } from './state.ts'
import type { PackageInfo } from './package.ts'

// 第一次纳入远端的只读命令必须经过宿主审核。精确角色授权、包审批和 MCP 策略同时生效。
const allowed = [
  'github library','github discover','github monitor',
  'weather','beatsaver search','beatsaver info','beatsaver latest',
  'music search','music info','music charts','music comments',
  'epic free','vr world','vr worlds search',
  'novel search','novel info','comic search','comic info',
  'booth search','booth item','booth shop','pixiv search','pixiv info','pixiv rank',
  'douyin hot','douyin info','douyin likes','douyin collects','douyin folders','douyin lists','heybox search','hupu find',
]
export function publicReads(id:string,info:PackageInfo|undefined) {
  if (!info || (id!=='beatsaver' && !info.manifest.hooks.includes('domain'))) return []
  return info.commands.filter(c=>!c.hidden && !c.localOnly)
    .map(c=>[id,...c.path].join(' ')).filter(name=>allowed.includes(name))
}

type Metadata = Map<string,PackageInfo>
export function approvalFor(id:string,pins:Installed[],metadata:Metadata) {
  const reads=publicReads(id,metadata.get(id))
  if (!reads.length) return
  const seen = new Set<string>()
  const closure: string[][]=[]
  function add(key:string) {
    if (seen.has(key)) return
    seen.add(key)
    const pin=pins.find(p=>p.id===key)
    const meta=metadata.get(key)?.manifest
    if (!pin || !meta) {closure.push([key,'unavailable']);return}
    closure.push([key,pin.sha256,pin.signedAtSequence?'official':'local'])
    for (const dependency of Object.keys({...meta.dependencies,...meta.optionalDependencies}).sort()) add(dependency)
  }
  add(id)
  return hash(JSON.stringify([reads,closure]))
}

export function activeReads(id:string,body:Body,metadata:Metadata) {
  const grant=body.serviceApprovals?.[id]
  if (!grant || grant!==approvalFor(id,body.packages,metadata)) return []
  return publicReads(id,metadata.get(id))
}
