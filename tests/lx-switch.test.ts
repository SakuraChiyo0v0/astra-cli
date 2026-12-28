import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { AstraError } from '../src/core/errors.ts'
import { canSwitch, downloadTrack } from './legacy/music/download.ts'
import { addSource } from './legacy/music/lx/store.ts'
import { setConfig } from '../src/core/config.ts'
import { closeState } from '../src/core/state.ts'
import type { Track } from './legacy/music/netease.ts'
test('do not retry a write failure or cancellation', () => {
  assert(!canSwitch(new Error('disk full')))
  assert(!canSwitch(new AstraError('CANCELLED', 'cancel')))
  assert(canSwitch(new AstraError('NETWORK_ERROR', 'network')))
})
test('wrong full audio after valid probe switches source before saving', async () => {
  const d = mkdtempSync(join(tmpdir(), 'astra-switch-'))
  process.env.ASTRA_HOME = d
  process.env.ASTRA_MUSIC_DIR = join(d, 'music')
  process.env.ASTRA_DB_URL = 'sqlite:' + join(d, 'state.db')
  setConfig('music.lyric', 'none')
  setConfig('music.wordLyric', 'off')
  const audio = (duration: number) => {
    const path = join(d, duration + '.mp3')
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=' + duration,
      '-b:a',
      '128k',
      path,
    ])
    return readFileSync(path)
  }
  const clip = audio(1),
    full = audio(8)
  const saved: string[] = []
  const server = createServer((req, res) => {
    if (!req.headers.range) saved.push(req.url!)
    res.end(req.url === '/clip' ? clip : full)
  })
  try {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw Error('listen failed')
    for (const id of ['clip', 'full']) {
      const file = join(d, id + '.js')
      writeFileSync(
        file,
        `lx.on('request',()=> 'http://127.0.0.1:${addr.port}/${id}');lx.send('inited',{sources:{wy:{actions:['musicUrl'],qualitys:['128k']}}})`,
      )
      await addSource(file, id)
    }
    const song = {
      id: '123',
      artists: ['Test'],
      title: 'Fixture',
      aliases: [],
      translations: [],
      album: 'Album',
      durationMs: 8000,
    } as unknown as Track
    const result = await downloadTrack(song, { quality: '128k' })
    assert.equal(result.source, 'full@wy')
    assert.deepEqual(saved, ['/clip', '/full'])
    assert.match(result.warnings.join(' '), /clip@wy/)
  } finally {
    server.close()
    await closeState()
    rmSync(d, { recursive: true, force: true })
  }
})
