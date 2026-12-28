import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chooseOriginal } from './legacy/music/original.ts'
import { verifyRoute } from './legacy/music/verify-route.ts'
import { probeFile } from './legacy/music/audio.ts'
import type { Track } from './legacy/music/netease.ts'

const { tracks, hits }: {tracks: Track[], hits: Track[]} =
  JSON.parse(readFileSync(new URL('./fixtures/artist-original.json',import.meta.url),'utf8'))

test('普通搜索缺歌时，按歌手目录核对专辑版，双向输入均可', () => {
  for (const [word,id] of Object.entries({
    '周杰伦 晴天':'186016','晴天 周杰伦':'186016','周杰伦的《晴天》':'186016','周杰伦的晴天':'186016',
    '周杰伦 - 七里香':'186001','夜曲 周杰伦':'185904','周杰伦 稻香':'185709',
  })) assert.equal(chooseOriginal(word,[...hits,...tracks]).pick?.track.id,id,word)
})
test('不因翻唱、相似名字或现场专辑误选', () => {
  assert.equal(chooseOriginal('周杰伦 晴天',hits).pick,null)
  assert.equal(chooseOriginal('周杰伦 晴天',tracks.filter(t=>t.id!=='186016')).pick,null)
  assert.equal(chooseOriginal('周杰 晴天',tracks).pick,null)
  assert.equal(chooseOriginal('周杰伦 晴天 Live',tracks).pick,null)
})
test('FLAC 尾部修复后逐字节还原，内部损坏和缺失校验值不能放行', async () => {
  const d=mkdtempSync(join(tmpdir(),'astra-tail-'))
  try {
    const f=join(d,'audio.flac')
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=duration=4','-sample_fmt','s32',f])
    const clean=readFileSync(f)
    const song={...tracks[0]!,durationMs:4000}
    const verify=async()=>verifyRoute(f,song,await probeFile(f,4000))
    await verify()
    assert.deepEqual(readFileSync(f),clean)
    const dirty=Buffer.concat([clean,Buffer.alloc(30,0x37)])
    writeFileSync(f,dirty)
    await verify()
    assert.deepEqual(readFileSync(f).length,clean.length)
    assert(readFileSync(f).equals(clean))
    for(const broken of [Buffer.from(dirty).fill(0,26,42),Buffer.from(dirty).fill(0,12000,12500),clean.subarray(0,-50)]){
      writeFileSync(f,broken)
      await assert.rejects(verify)
    }
  }finally{rmSync(d,{recursive:true,force:true})}
})
test('歌名在前时不能把歌手拼进标题，误选其他人作品', () => {
  const joined: Track[] = JSON.parse(readFileSync(new URL('./fixtures/joined-title.json',import.meta.url),'utf8'))
  assert(joined.length)
  assert.equal(chooseOriginal('七里香 周杰伦',joined).pick,null)
  assert.equal(chooseOriginal('七里香 周杰伦',[...joined,...tracks]).pick?.track.id,'186001')
})
