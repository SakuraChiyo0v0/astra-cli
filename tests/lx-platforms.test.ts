import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { type Hit, selectHit, parseHits, lxInfo } from './legacy/music/platforms.ts'
import { conflictingTags } from './legacy/music/verify-route.ts'
import type { Track } from './legacy/music/netease.ts'
import { loadLxSource } from './legacy/music/lx/host.ts'
const song = {
  title: '晴天',
  artists: ['周杰伦'],
  album: '叶惠美',
  durationMs: 269746,
  aliases: [],
} as unknown as Track
const real: Record<string, Hit[]> = JSON.parse(
  readFileSync(new URL('./fixtures/lx-platforms.json', import.meta.url), 'utf8'),
)
test('real search candidates: same recording even when re-ordered', () => {
  for (const [p, id] of Object.entries({
    kw: '228908',
    tx: '0039MnYb0qxYhV',
    mg: '60054701923',
    kg: 'B3A52A7A958BF0AED0EBFBA2E9A818B7',
  })) {
    const hits = real[p]!
    assert.equal(selectHit(song, [...hits].reverse())?.id, id)
    assert.equal(
      selectHit(
        song,
        hits.filter((x) => x.id !== id),
      ),
      undefined,
    )
  }
})
test('reject other artists, variants, excessive duration gap and ties', () => {
  const h = real.kw![0]!
  for (const diff of [
    { artists: ['翻唱'] },
    { artists: ['周杰伦', '其他'] },
    { title: '晴天 (Live)' },
    { album: '演唱会 Live' },
    { title: '晴天 (伴奏)' },
    { seconds: 273 },
    { seconds: null, album: '' },
  ]) {
    assert.equal(selectHit(song, [{ ...h, ...diff }]), undefined)
  }
  assert.equal(selectHit(song, [h, { ...h, id: 'two' }]), undefined)
  assert.equal(selectHit({ ...song, title: '晴天 (Live)' }, [h]), undefined)
  assert(conflictingTags(song, '晴天 (Live)'))
  assert(conflictingTags(song, '晴天', '其他'))
  assert(conflictingTags(song, '晴天', '周杰伦', '精选集'))
  assert(!conflictingTags(song, '晴天', '周杰伦', '叶惠美'))
})
test('platform IDs: mid, hash, copyrightId', () => {
  const tx = parseHits('tx', {
    data: {
      song: {
        list: [{ songmid: 'mid', songid: 123, songname: '晴天', singer: [{ name: '周杰伦' }], interval: 269 }],
      },
    },
  })[0]!
  assert.equal(lxInfo('tx', tx).songmid, 'mid')
  assert.equal(lxInfo('kg', real.kg![0]!).hash, real.kg![0]!.id)
  assert.equal(
    parseHits('mg', { songResultData: { result: [{ copyrightId: '60054701923' }] } })[0]!.id,
    '60054701923',
  )
  assert.throws(() => parseHits('mg', {}))
})
test('qsvip uses musicSearch callback; do not guess missing IDs', async () => {
  const src = await loadLxSource(
    `
 lx.on(lx.EVENT_NAMES.request,({action,source,info})=>({list:action==='musicSearch'&&source==='qsvip'&&info.keyword==='晴天'?[{name:'晴天',singer:'周杰伦',duration:269,albumName:'叶惠美',id:'QS1'}]:[]}))
 lx.send(lx.EVENT_NAMES.inited,{sources:{qsvip:{name:'QS',actions:['musicSearch','musicUrl'],qualitys:['flac']}}})
 `,
    'test.js',
  )
  const r = await src.search!('qsvip', '晴天')
  assert.equal(selectHit(song, parseHits('qsvip', r as { list: [] }))?.id, 'QS1')
})

test('health never treats missing search or nonmatching recordings as playable', async () => {
  const { checkPlatform } = await import('./legacy/music/resolve.ts')
  let calls = 0
  const item = {
    record: { id: 'fixture' },
    source: {
      sources: { qsvip: { actions: ['musicUrl', 'musicSearch'], qualitys: ['flac'] } },
      musicUrl: async () => {
        calls++
        return ''
      },
      search: async () => ({
        list: [{ name: '晴天 (Live)', singer: '周杰伦', albumName: '叶惠美', duration: 269, id: 'wrong' }],
      }),
    },
  }
  const run = (p: 'tx' | 'qsvip') =>
    checkPlatform(item as unknown as Parameters<typeof checkPlatform>[0], p, song, 'flac')
  assert.equal((await run('tx')).status, 'unsupported')
  assert.equal((await run('qsvip')).status, 'no_unique_match')
  item.source.search = async () => {
    throw Error('HTTP 404')
  }
  assert.equal((await run('qsvip')).status, 'search_error')
  assert.equal(calls, 0)
})

test('full verification rejects incorrect duration and embedded version before tagging', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const { verifyRoute } = await import('./legacy/music/verify-route.ts')
  const { probeFile } = await import('./legacy/music/audio.ts')
  const dir = await mkdtemp(join(tmpdir(), 'lx-check-'))
  try {
    const file = join(dir, 'test.flac')
    const recording = { ...song, durationMs: 1000 }
    for (const title of ['晴天', '晴天 (Live)']) {
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=duration=1',
        '-metadata',
        'title=' + title,
        file,
      ])
      const probe = await probeFile(file, 1000)
      await assert.rejects(verifyRoute(file, song, probe), /时长/)
      if (title === song.title) assert.equal((await verifyRoute(file, recording, probe)).pcmVerified, true)
      else await assert.rejects(verifyRoute(file, recording, probe), /不符/)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
