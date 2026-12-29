import { hash } from './format.ts'
import type { Body, Installed } from './state.ts'
import type { PackageInfo } from './package.ts'
import { reportName, reportVersion, sessionAvailable } from './session-report.ts'

// 第一次纳入远端的只读命令必须经过宿主审核。精确角色授权、包审批和 MCP 策略同时生效。
const allowed = [
  'bili-music-sync status', 'bili-music-sync pending', 'bili-music-sync history',
  'github library','github discover','github monitor',
  'weather','beatsaver search','beatsaver info','beatsaver latest',
  'music search','music info','music charts','music comments',
  'epic free','vr world','vr worlds search',
  'novel search','novel info','comic search','comic info',
  'booth search','booth item','booth shop','pixiv search','pixiv info','pixiv rank',
  'douyin hot','douyin info','douyin likes','douyin collects','douyin folders','douyin lists','heybox search','hupu find',
]
export function publicReads(id:string,info:PackageInfo|undefined,pin?:Installed) {
  if (info?.manifest.assistant) {
    if (!pin?.enabled || pin.id!==id || (pin.signedAtSequence??0)<3) return []
    const {public:general=[], personal=[]} = info.manifest.assistant
    return [...general,...personal].sort()
  }
  if (info?.manifest.permissions && sessionAvailable(pin,info)) return [reportName]
  if (!info || info.manifest.permissions || (id!=='beatsaver' && id!=='bili-music-sync' && !info.manifest.hooks.includes('domain'))) return []
  return info.commands.filter(c=>!c.hidden && !c.localOnly)
    .map(c=>[id,...c.path].join(' ')).filter(name=>allowed.includes(name))
}

// 交互式服务不能接管任务执行节点。部分命令（如 music get）只有单项操作可远程完成。
const nodeOnly = new Set([
  'bili bulk', 'bili space', 'bili later', 'bili history', 'bili subscribe run', 'bili job cancel',
  'music batch', 'music daily', 'music liked', 'music upgrade', 'music cloud sync', 'music subscribe run',
  'novel get', 'novel index', 'novel subscribe run', 'comic get', 'jm get', 'jm subscribe run',
  'steam up', 'steam down', 'steam status',
])
const adminOnly = new Set([
  'music source add', 'music source remove', 'music source enable', 'music source disable',
  'device add', 'device remove', 'llm provider add', 'llm provider remove', 'mail code', 'mail default',
])

export function trustedEligible(name: string, pin: Installed) {
  // stable-3 是首个正式发行批次，旧预览包和本地包均不参与可信委托。
  if (!pin.signedAtSequence || pin.signedAtSequence < 3) return false
  if (/^\S+ (login|logout|auth|auth-url|cookie|token)( |$)/.test(name)) return false
  if (name.startsWith('bili-music-sync ')) return false // 只提供经安装审批的查询，执行留给文件 owner
  if (name.startsWith('github ')) return false // 仍按原来的 GitHub 公开查询策略
  if (name.startsWith('steam idle ') || name.endsWith(' job resume')) return false
  return !adminOnly.has(name) && !nodeOnly.has(name)
}

type Metadata = Map<string,PackageInfo>
export function approvalFor(id:string,pins:Installed[],metadata:Metadata) {
  const reads=publicReads(id,metadata.get(id),pins.find(p=>p.id===id))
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
  const assistant=metadata.get(id)?.manifest.assistant
  if (assistant) return hash(JSON.stringify(['assistant/1',assistant,closure]))
  return hash(JSON.stringify(reads.includes(reportName)?[reads,closure,reportVersion]:[reads,closure]))
}

export function activeReads(id:string,body:Body,metadata:Metadata) {
  const grant=body.serviceApprovals?.[id]
  if (!grant || grant!==approvalFor(id,body.packages,metadata)) return []
  return publicReads(id,metadata.get(id),body.packages.find(p=>p.id===id))
}
