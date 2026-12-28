export type Extension = Record<string, (...args: never[]) => unknown>
export type Values = (string | number | null)[]
export interface SessionView {
  uid: string | null
  nickname: string | null
  vip: boolean | null
  savedAt: string
  digest: string
  canWrite: boolean
}
export interface LoginResult {
  state: 'waiting' | 'scanned' | 'expired' | 'success' | 'unknown'
  code: number
  message: string | null
  account: SessionView | null
}
export interface WatchRow {
  business?: string
  id?: number
  history?: { business?: string; oid?: number; bvid?: string }
  view_at: number
  title?: string
  author_name?: string
  bvid?: string
  progress?: number
}
export interface WatchArchive {
  watermark(): Promise<number>
  persist(rows: WatchRow[], at: string): Promise<{ unique: number; changed: number }>
  stats(): Promise<Record<string, unknown>>
  search(term: string, limit: number): Promise<Record<string, unknown>[]>
}

export interface HttpOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  retries?: number
  signal?: AbortSignal
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

export interface ProbeResult {
  durationSec: number | null
  videoCodec: string | null
  audioCodec: string | null
  width: number | null
  height: number | null
}

export type AudioFormat = 'flac' | 'mp3' | 'm4a' | 'ogg' | 'unknown'

export interface TagData {
  title: string
  artists: string[]
  album: string | null
  albumArtists: string[]
  date: string | null
  trackNo: number | null
  trackTotal: number | null
  discNo: number | null
  publisher: string | null
  lyrics: string | null
  cover: { mime: string; data: Buffer } | null
  source: { platform: string; id: string }
  extra?: Record<string, string>
}

export interface MirrorFile {
  platform: string
  nativeId: string
  kind: string
  title: string
  artists?: string | null
  album?: string | null
  durationMs?: number | null
  meta?: unknown
  path: string
  bytes?: number | null
  sha256?: string | null
}

export type JobStatus = 'queued' | 'running' | 'done' | 'partial' | 'failed' | 'cancelled' | 'interrupted'

export type ItemStatus = 'queued' | 'running' | 'downloaded' | 'skipped' | 'failed'

export interface JobView {
  id: string
  domain: string
  kind: string
  title: string
  status: JobStatus
  profile: string | null
  total: number
  done: number
  skipped: number
  failed: number
  createdAt: string
  updatedAt: string
  owner: string | null
  error: string | null
  meta: Record<string, unknown> | null
}

export interface JobItemView {
  seq: number
  id: string
  title: string
  subtitle: string | null
  status: ItemStatus
  profile: string | null
  path: string | null
  error: string | null
  note: string | null
  meta: Record<string, unknown> | null
}

export interface JobItemInput {
  id: string
  title: string
  subtitle?: string | null
  meta?: Record<string, unknown>
}

export interface ItemOutcome {
  status: 'downloaded' | 'skipped'
  profile?: string | null
  path?: string | null
  note?: string | null
  meta?: Record<string, unknown>
}

export interface WorkerContext {
  jobId: string
  domain: string
  cancelled: () => Promise<boolean>
  report: (seq: number, outcome: ItemOutcome | { status: 'failed'; error: string }) => Promise<void>
  shared: Map<string, unknown>
}

export type ItemHandler = (
  item: { seq: number; id: string; meta: Record<string, unknown> },
  ctx: WorkerContext,
) => Promise<ItemOutcome>

export interface CreateJobOptions {
  domain: string
  kind: string
  title: string
  profile?: string | null
  items: JobItemInput[]
  meta?: Record<string, unknown>
}

export interface SubscriptionRow {
  id: string
  kind: string
  target_id: string
  title: string
  quality: string | null
  every_hours: number
  enabled: number
  last_checked_at: string | null
  last_seen: string | null
  last_job_id: string | null
  audio_only: number
  pages_mode: string
  seen_pages: string
  audio_album: string | null
}

export interface JobHandler {
  concurrency(meta: Record<string, unknown>): number
  handle: ItemHandler
  summary(items: JobItemView[]): string[]
  sweep?(): Promise<void>
  afterFinish?(job: JobView, items: JobItemView[]): Promise<void>
}
export interface Subscriptions {
  list(prefix?: string): Promise<SubscriptionRow[]>
  add(fields: Values): Promise<void>
  remove(id: string): Promise<number>
  patch(id: string, fields: Record<string, string | number | null>): Promise<void>
  readyPages(job?: string): Promise<{ native_id: string; status: string; meta: string | null }[]>
  finish(
    id: string,
    now: string,
    seen: string,
    pages: string,
    jobId: string | null,
    count: number,
    note: string,
  ): Promise<void>
}
export interface JobServices {
  create(options: CreateJobOptions): Promise<JobView>
  get(id: string, withItems: boolean): Promise<{ job: JobView; items?: JobItemView[] }>
  list(limit: number, active: boolean): Promise<JobView[]>
  cancel(id: string): Promise<JobView>
  resume(id: string): Promise<JobView>
  spawn(id: string): Promise<number>
  label(status: JobStatus): string
}
export type FileServices = Pick<
  typeof import('node:fs'),
  | 'existsSync'
  | 'chmodSync'
  | 'readFileSync'
  | 'writeFileSync'
  | 'rmSync'
  | 'statSync'
  | 'openSync'
  | 'closeSync'
  | 'readdirSync'
  | 'readSync'
  | 'createWriteStream'
> &
  Pick<typeof import('node:fs/promises'), 'mkdir' | 'rename' | 'rm' | 'stat' | 'writeFile' | 'readdir'>
export interface NativeServices {
  getConfig(key: string): string
  homePath(...parts: string[]): string
  mediaRoot(): string
  musicRoot(): string
  biliAudioRoot(): string
  renderTemplate(template: string, vars: Record<string, string>): string
  sanitizeSegment(segment: string, maxLength?: number): string
  resolveInside(root: string, relative: string): string
  progress(event: string, fields?: Record<string, unknown>): void
  notify(text: string): Promise<boolean>
  request(url: string, options?: HttpOptions & { session?: string }): Promise<Response>
  writeQrPng(
    url: string,
    dest: string,
    options?: { scale?: number; margin?: number },
  ): { path: string; size: number }
  renderQrText(url: string): { art: string }
  probe(file: string, configured: string, signal?: AbortSignal): Promise<ProbeResult>
  runFfmpeg(configured: string, args: string[], signal?: AbortSignal, timeoutMs?: number): Promise<RunResult>
  writeTags(file: string, format: AudioFormat, tags: TagData): Promise<{ written: boolean; reason: string | null }>
  guard(ids: string[]): Promise<void>
  mirrorFile(entry: MirrorFile): Promise<boolean>
  files: FileServices
  session: {
    view(): SessionView | null
    poll(key: string, signal?: AbortSignal): Promise<LoginResult>
    clear(): boolean
  }
  history: WatchArchive
  subscriptions: Subscriptions
  jobs: JobServices
  dependencies: Readonly<Record<string, Extension>>
  error(
    code: string,
    message: string,
    opts?: {
      exitCode?: 1 | 2 | 3 | 4 | 5 | 130
      hint?: string
      details?: unknown
      retryable?: boolean
      cause?: unknown
    },
  ): Error & { code: string }
}
export type WorkerEntry = (
  services: NativeServices,
  start: (handler: JobHandler) => Promise<void>,
) => Promise<void>
