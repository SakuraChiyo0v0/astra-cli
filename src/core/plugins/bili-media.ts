import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import path from 'node:path'
import { astraHome, homePath } from '../paths.ts'
import { biliAudioRoot, mediaRoot, musicRoot, getConfig } from '../config.ts'
import { writeTags } from '../audio-tags.ts'
import { probe, runFfmpeg } from '../ffmpeg.ts'
import { renderTemplate, sanitizeSegment, resolveInside } from '../template.ts'
import { writeQrPng, renderQrText } from '../qr.ts'
import { mirrorFile } from '../db/mirror.ts'
import { guard } from '../db/retention.ts'
import type { FileServices, NativeServices } from './sdk/services.ts'
import { forbidden } from './bili-session.ts'
import { locations } from './state.ts'

const within = (root: string, file: string) => {
  const rel = path.relative(root, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

function verifyArgs(args: string[], allow: (file: unknown) => void) {
  // 只允许封装、写元数据、音频转码。每个输入和最后一个输出都要经过路径检查。
  const values: Record<string, RegExp> = {
    '-metadata': /^[A-Za-z_]+=[\s\S]+$/,
    '-map': /^[01]:[av]:0$/,
    '-map_metadata': /^-1$/,
    '-loglevel': /^error$/,
    '-c': /^copy$/,
    '-c:a': /^(copy|flac|aac|libmp3lame)$/,
    '-b:a': /^\d{2,3}k$/,
    '-movflags': /^\+faststart\+use_metadata_tags$/,
  }
  const output = args.at(-1)
  if (!output || !path.isAbsolute(output)) forbidden()
  allow(output)
  let inputs = 0
  for (let i = 0; i < args.length - 1; i++) {
    const flag = args[i]!
    if (['-hide_banner', '-y', '-vn'].includes(flag)) continue
    const value = args[++i]
    if (!value || i >= args.length - 1) forbidden()
    if (flag === '-i') {
      if (!path.isAbsolute(value)) forbidden()
      inputs++
      allow(value)
    } else if (!Object.hasOwn(values, flag) || !values[flag]!.test(value)) forbidden()
  }
  if (inputs < 1 || inputs > 2) forbidden()
}

/** 受信原生包的便捷接口与误用检查，并非 Node 代码沙箱。 */
export function mediaServices(command: string, owner: boolean, out: unknown, check: () => Promise<void>) {
  const access = () => {
    if (!owner) forbidden()
  }
  const home = astraHome()
  const roots = [
    mediaRoot(),
    biliAudioRoot(),
    homePath('video', 'subtitles'),
    homePath('bili-album'),
    homePath('bili-dyn'),
  ]
  const pending = homePath('bili-login-pending.json')
  const exact = [homePath('bili-doctor-probe.mp4')]
  if (command.startsWith('bili login ')) exact.push(pending, homePath('bili-login-qr.png'))
  let outputDir: string | undefined
  if (typeof out === 'string' && out) {
    if (command === 'bili danmaku') {
      exact.push(path.resolve(out))
      outputDir = path.dirname(path.resolve(out))
    } else roots.push(path.resolve(out))
  }
  const restricted = locations()
  function allow(value: unknown, directory = false) {
    access()
    if (typeof value !== 'string' || !value || value.includes('\0')) forbidden()
    const file = path.resolve(value)
    const key = path.relative(home, file).replaceAll('\\', '/').toLowerCase()
    if (
      /^(?:token|db-url|config\.json|[^/]+-session\.json|astra\.db(?:-wal|-shm)?|backups(?:\/.*)?|logs(?:\/.*)?)$/.test(
        key,
      ) ||
      (key.startsWith('bili-login-') && !command.startsWith('bili login '))
    )
      forbidden()
    if (
      !exact.includes(file) &&
      !(directory && file === outputDir && !within(home, file)) &&
      !roots.some((r) => !within(r, home) && within(r, file))
    )
      forbidden()
    if (
      within(restricted.root, file) ||
      within(restricted.store, file) ||
      (within(home, file) && !exact.includes(file) && path.dirname(file) === home && !directory)
    )
      forbidden()
    // 检查已经存在的祖先，包括 Windows 目录联接和坏链接。
    for (let cur = file; ; cur = path.dirname(cur)) {
      if (fs.lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) forbidden()
      if (path.dirname(cur) === cur) break
    }
  }
  const opened = new Set<number>()
  const files = {} as FileServices
  const wrap = (name: keyof FileServices, fn: Function, asyncWrite = false) => {
    Object.assign(files, {
      [name]: (...args: unknown[]) => {
        if (name === 'readSync' || name === 'closeSync') {
          if (!opened.has(args[0] as number)) forbidden()
          if (name === 'closeSync') opened.delete(args[0] as number)
        } else {
          allow(args[0], ['mkdir', 'readdir', 'readdirSync'].includes(name))
          if (name === 'rename') allow(args[1])
          if (name === 'openSync' && args[1] !== 'r') forbidden()
          if (name === 'chmodSync' && (args[0] !== pending || args[1] !== 0o600)) forbidden()
          if ((name === 'rmSync' || name === 'rm') && (args[1] as fs.RmOptions)?.recursive) forbidden()
        }
        const call = () => Reflect.apply(fn, undefined, args)
        if (asyncWrite) return check().then(call)
        const result = call()
        if (name === 'openSync') opened.add(result)
        return result
      },
    })
  }
  for (const key of [
    'existsSync',
    'chmodSync',
    'readFileSync',
    'writeFileSync',
    'rmSync',
    'statSync',
    'openSync',
    'closeSync',
    'readdirSync',
    'readSync',
    'createWriteStream',
  ] as const)
    wrap(key, fs[key])
  for (const key of ['mkdir', 'rename', 'rm', 'stat', 'writeFile', 'readdir'] as const)
    wrap(key, fsp[key], ['mkdir', 'writeFile', 'rename'].includes(key))
  const config = (key: string) => {
    access()
    if (!key.startsWith('bili.') && !['music.ffmpeg', 'music.dir', 'music.template'].includes(key)) forbidden()
    return getConfig(key)
  }
  const binary = (value: string) => {
    if (value !== config('music.ffmpeg')) forbidden()
  }
  return {
    files,
    getConfig: config,
    mediaRoot: () => {
      access()
      return mediaRoot()
    },
    musicRoot: () => {
      access()
      return musicRoot()
    },
    biliAudioRoot: () => {
      access()
      return biliAudioRoot()
    },
    homePath(...parts) {
      const f = homePath(...parts)
      allow(f, true)
      return f
    },
    renderTemplate,
    sanitizeSegment,
    resolveInside,
    renderQrText,
    writeQrPng(url, file, options) {
      allow(file)
      if (command !== 'bili login start' || file !== homePath('bili-login-qr.png')) forbidden()
      return writeQrPng(url, file, options)
    },
    async probe(file, configured, signal) {
      allow(file)
      binary(configured)
      return probe(file, configured, signal)
    },
    async runFfmpeg(configured, args, signal, timeout) {
      binary(configured)
      verifyArgs(args, allow)
      await check()
      return runFfmpeg(configured, args, signal, timeout)
    },
    async writeTags(file, format, tags) {
      allow(file)
      if (tags.source.platform !== 'bilibili') forbidden()
      await check()
      return writeTags(file, format, tags)
    },
    async guard(ids) {
      access()
      if (!ids.every((id) => /^bili:BV[a-zA-Z0-9]+_p\d+$/.test(id))) forbidden()
      await check()
      await guard(ids)
    },
    async mirrorFile(entry) {
      allow(entry.path)
      if (
        entry.platform !== 'bili' ||
        !/^BV[a-zA-Z0-9]+_p\d+$/.test(entry.nativeId) ||
        !['audio', 'video'].includes(entry.kind)
      )
        forbidden()
      await check()
      return mirrorFile(entry)
    },
  } satisfies Partial<NativeServices>
}
