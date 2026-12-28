// SDK 1.2 的宿主侧白名单。保持与插件仓 domain-sdk/services.json 一致，禁止转发未声明的导出。
import { createDomainEntry, createDomainJobs, domainSignal, guardDomainIO } from './domain-jobs.ts'
import type { Bundle } from './loader.ts'
import * as s0 from '../audio-tags.ts'
import * as s1 from '../audit.ts'
import * as s2 from '../config.ts'
import * as s3 from '../confirm.ts'
import * as s4 from '../db/index.ts'
import * as s5 from '../db/migrations.ts'
import * as s6 from '../db/mirror.ts'
import * as s7 from '../db/retention.ts'
import * as s8 from '../doctor.ts'
import * as s9 from '../domain.ts'
import * as s11 from '../errors.ts'
import * as s12 from '../ffmpeg.ts'
import * as s13 from '../http.ts'
import * as s14 from '../identity.ts'
import * as s15 from '../imagecheck.ts'
import * as s17 from '../notify.ts'
import * as s18 from '../output.ts'
import * as s19 from '../paths.ts'
import * as s20 from '../private-file.ts'
import * as s21 from '../proxy.ts'
import * as s22 from '../qr.ts'
import * as s23 from '../sessions.ts'
import * as s24 from '../state.ts'
import * as s25 from '../template.ts'

function requestOptions<T extends { signal?: AbortSignal }>(options: T) {
  const signal = domainSignal(options.signal)
  return signal ? { ...options, signal } : options
}

function binary(run: typeof s12.runBinary) {
  return guardDomainIO((source: string, args: string[], signal?: AbortSignal, timeout?: number) => {
    const abort = domainSignal(signal)
    abort?.throwIfAborted()
    return run(source, args, abort, timeout)
  })
}
const shared = Object.freeze({
  'audio-tags': Object.freeze({
    audioPayload: s0.audioPayload,
    extractCoverArt: s0.extractCoverArt,
    hasCoverArt: s0.hasCoverArt,
    readTags: s0.readTags,
    writeTags: guardDomainIO(s0.writeTags),
  }),
  audit: Object.freeze({ audited: s1.audited }),
  config: Object.freeze({ getConfig: s2.getConfig, musicRoot: s2.musicRoot, setConfig: s2.setConfig }),
  confirm: Object.freeze({
    bindingMatches: s3.bindingMatches,
    clearPending: s3.clearPending,
    consume: s3.consume,
    prepare: s3.prepare,
    readPending: s3.readPending,
  }),
  'db/index': Object.freeze({ openDatabase: s4.openDatabase, redact: s4.redact }),
  'db/migrations': Object.freeze({ MIGRATIONS: s5.MIGRATIONS, appliedMigrations: s5.appliedMigrations }),
  'db/mirror': Object.freeze({
    mirrorFile: guardDomainIO(s6.mirrorFile),
    mirrorTrack: guardDomainIO(s6.mirrorTrack),
  }),
  'db/retention': Object.freeze({ guard: s7.guard, holds: s7.holds }),
  doctor: Object.freeze({ checkWritable: s8.checkWritable }),
  domain: Object.freeze({ defineDomain: s9.defineDomain }),
  errors: Object.freeze({
    AstraError: s11.AstraError,
    invalidInput: s11.invalidInput,
    toAstraError: s11.toAstraError,
  }),
  ffmpeg: Object.freeze({
    ffmpegPath: s12.ffmpegPath,
    probe: guardDomainIO((file: string, configured: string, signal?: AbortSignal) =>
      s12.probe(file, configured, domainSignal(signal)),
    ),
    runBinary: binary(s12.runBinary),
    runFfmpeg: binary(s12.runFfmpeg),
    runFfprobe: binary(s12.runFfprobe),
  }),
  http: Object.freeze({
    httpJson: guardDomainIO((url: string, options: s13.HttpOptions = {}) =>
      s13.httpJson(url, requestOptions(options)),
    ),
    httpRequest: guardDomainIO((url: string, options: s13.HttpOptions = {}) =>
      s13.httpRequest(url, requestOptions(options)),
    ),
    safeHost: s13.safeHost,
  }),
  identity: Object.freeze({ currentIdentity: s14.currentIdentity }),
  imagecheck: Object.freeze({ verifyImage: s15.verifyImage }),
  notify: Object.freeze({ notify: guardDomainIO(s17.notify) }),
  output: Object.freeze({ okResult: s18.okResult, progress: s18.progress }),
  paths: Object.freeze({ ensureDir: s19.ensureDir, homePath: s19.homePath }),
  'private-file': Object.freeze({ writePrivateFile: s20.writePrivateFile }),
  proxy: Object.freeze({
    proxiedRequest: guardDomainIO((url: string, options: s21.ProxiedRequestOptions = {}) =>
      s21.proxiedRequest(url, requestOptions(options)),
    ),
    proxyConfig: s21.proxyConfig,
    shouldProxy: s21.shouldProxy,
  }),
  qr: Object.freeze({ renderQrText: s22.renderQrText, writeQrPng: s22.writeQrPng }),
  sessions: Object.freeze({ absentView: s23.absentView, digestOf: s23.digestOf, removeFile: s23.removeFile }),
  state: Object.freeze({
    all: s24.all,
    num: s24.num,
    numOrNull: s24.numOrNull,
    one: s24.one,
    recordSubscriptionRun: s24.recordSubscriptionRun,
    run: s24.run,
    tx: s24.tx,
  }),
  template: Object.freeze({
    renderTemplate: s25.renderTemplate,
    resolveInside: s25.resolveInside,
    sanitizeSegment: s25.sanitizeSegment,
  }),
})
export function domainServices(bundle: Bundle) {
  return Object.freeze({
    ...shared,
    jobs: createDomainJobs(bundle),
    ...(bundle.pin.id === 'steam' ? { entry: createDomainEntry(bundle) } : {}),
  })
}
