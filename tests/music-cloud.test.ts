/**
 * 云盘：行的映射、筛选、容量格式、翻页终止条件。
 *
 * 这几条都是纯函数，但它们错的表现都很像“接口有问题”：
 * - offset 没生效 → 翻页拿到的都是前 10 条，看着像云盘只有 10 首
 * - bitrate 哨兵值当成真码率 → 报表里出现“999 kbps”这种不存在的档
 * - 上游一直说 hasMore → 死循环
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audioMimeOf, buildPayloadContainer, filterCloudSongs, guessFromFileName, humanBytes, listCloudWith, mapCloudSong, parsePayloadContainer, sanitizeFileName } from './legacy/music/cloud.ts'

test('普通行：取 songId / 歌名 / 歌手 / 大小 / 时间', () => {
  const song = mapCloudSong({
    songId: 3425064490,
    songName: '示例歌',
    artist: '东洋雪莲',
    album: '',
    fileName: '示例歌.mp3',
    fileSize: 5008741,
    bitrate: 185,
    addTime: 1787463520822,
    matchType: 'unmatched',
    privateCloud: { md5: 'abc' },
  })
  assert.equal(song.id, '3425064490')
  assert.equal(song.title, '示例歌')
  assert.equal(song.artist, '东洋雪莲')
  assert.equal(song.album, null)
  assert.equal(song.sizeBytes, 5008741)
  assert.equal(song.bitrateKbps, 185)
  assert.equal(song.uploadedAt, 1787463520822)
  assert.equal(song.matched, false)
  assert.equal(song.md5, 'abc')
})

test('只有 privateCloud 时也能拼出可用条目（文件名兜底标题）', () => {
  const song = mapCloudSong({
    fileSize: 1234,
    privateCloud: { md5: 'x', fileName: '陈琳 - 十二种颜色.flac', fileSize: 1234, addTime: 1000 },
    simpleSong: { id: 42, name: '', dt: 213000 },
  })
  assert.equal(song.id, '42')
  assert.equal(song.title, '陈琳 - 十二种颜色')
  assert.equal(song.sizeBytes, 1234)
  assert.equal(song.uploadedAt, 1000)
  assert.equal(song.durationMs, 213000)
})

test('bitrate 的 999000 是上传哨兵值，不能当 kbps 报', () => {
  assert.equal(mapCloudSong({ songId: 1, bitrate: 999000 }).bitrateKbps, null)
  assert.equal(mapCloudSong({ songId: 1, bitrate: 320 }).bitrateKbps, 320)
  assert.equal(mapCloudSong({ songId: 1 }).bitrateKbps, null)
})

test('筛选：歌名 / 歌手 / 文件名任一命中（全角半角都认）', () => {
  const list = [
    mapCloudSong({ songId: 1, songName: '星と僕らと', artist: '東雪蓮', fileName: '星と僕らと.mp3' }),
    mapCloudSong({ songId: 2, songName: '精卫DJ', artist: 'ＡＩ東', fileName: '精卫DJ.mp3' }),
    mapCloudSong({ songId: 3, songName: '关山酒', artist: '雪莲', fileName: '关山酒DJ.mp3' }),
  ]
  assert.equal(filterCloudSongs(list, undefined).length, 3)
  assert.deepEqual(filterCloudSongs(list, '精卫').map((s) => s.id), ['2'])
  assert.deepEqual(filterCloudSongs(list, '蓮').map((s) => s.id), ['1'])
  assert.deepEqual(filterCloudSongs(list, '雪莲').map((s) => s.id), ['3'])
  assert.deepEqual(filterCloudSongs(list, 'ai東').map((s) => s.id), ['2'])
  assert.deepEqual(filterCloudSongs(list, 'dj').map((s) => s.id), ['2', '3'])
  assert.equal(filterCloudSongs(list, '不存在').length, 0)
})

test('容量格式：1024 进制、一位小数，null 原样', () => {
  assert.equal(humanBytes(0), '0 B')
  assert.equal(humanBytes(1023), '1023 B')
  assert.equal(humanBytes(1024), '1.0 KB')
  assert.equal(humanBytes(5008741), '4.8 MB')
  assert.equal(humanBytes(955852292), '911.6 MB')
  assert.equal(humanBytes(64424509440), '60.0 GB')
  assert.equal(humanBytes(null), null)
})


test('上传：文件名清洗只去结构字符，保留中文与空格', () => {
  assert.equal(sanitizeFileName('/a/b/陈琳 - 十二种颜色.mp3'), '陈琳 - 十二种颜色.mp3')
  assert.equal(sanitizeFileName('a:b*c?.flac'), 'a_b_c_.flac')
  assert.equal(sanitizeFileName('  multiple   spaces.mp3  '), 'multiple spaces.mp3')
})

test('上传：格式白名单与 MIME', () => {
  assert.equal(audioMimeOf('x.MP3'), 'audio/mpeg')
  assert.equal(audioMimeOf('x.flac'), 'audio/flac')
  assert.equal(audioMimeOf('x.m4a'), 'audio/mp4')
  assert.equal(audioMimeOf('x.txt'), null)
  assert.equal(audioMimeOf('x'), null)
})

test('上传：标签缺失时按「歌手 - 歌名」拆文件名', () => {
  assert.deepEqual(guessFromFileName('陈琳 - 十二种颜色.mp3'), { artist: '陈琳', title: '十二种颜色' })
  assert.deepEqual(guessFromFileName('无名.mp3'), { artist: null, title: '无名' })
  // 歌名里本身带连字符时不拆（没有两侧空格）
  assert.deepEqual(guessFromFileName('Re-for 500.mp3'), { artist: null, title: 'Re-for 500' })
})


test('伪装容器：任意字节进、原样出（含 sha256 与文件名）', () => {
  const payload = Buffer.from('这是一个不是音频的测试文件\n'.repeat(20))
  const container = buildPayloadContainer(payload, '测试.txt')
  // 容器必须是合法 mp3 开头（ID3）
  assert.equal(container.subarray(0, 3).toString('latin1'), 'ID3')
  const parsed = parsePayloadContainer(container)
  assert.ok(parsed && !('error' in parsed))
  if (!parsed || 'error' in parsed) return
  assert.equal(parsed.header.name, '测试.txt')
  assert.equal(parsed.header.size, payload.length)
  assert.equal(parsed.payload.equals(payload), true)
})

test('伪装容器：普通音频返回 null（不误判成容器）', () => {
  assert.equal(parsePayloadContainer(Buffer.from('ID3fake-mp3-bytes')), null)
})

test('伪装容器：截断或改字节要报错，不能写出半截文件', () => {
  const payload = Buffer.from('0123456789'.repeat(10))
  const container = buildPayloadContainer(payload, 'a.bin')
  const cut = container.subarray(0, container.length - 5)
  const erased = parsePayloadContainer(cut)
  assert.ok(erased && 'error' in erased)
  const tampered = Buffer.from(container)
  tampered[tampered.length - 1] = (tampered[tampered.length - 1]! + 1) % 256
  const bad = parsePayloadContainer(tampered)
  assert.ok(bad && 'error' in bad)
})

test('伪装容器：载荷里本身含魔数字符串也能正确取最后一段', () => {
  const tricky = Buffer.from('head ASTRA-PAYLOAD/1 {"name":"x"} not really\nmid')
  const container = buildPayloadContainer(tricky, 'tricky.bin')
  const parsed = parsePayloadContainer(container)
  assert.ok(parsed && !('error' in parsed))
  if (!parsed || 'error' in parsed) return
  assert.equal(parsed.payload.equals(tricky), true)
})

test('翻页：按 hasMore 一路取到底，凑够 count 就停', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ songId: i + 1, songName: `s${i + 1}` }))
  const calls: number[] = []
  // 每页最多给 2 条，逼它翻四页（真实接口单页上限 500，这里只是把翻页逻辑跑满）
  const result = await listCloudWith(async (offset) => {
    calls.push(offset)
    const data = rows.slice(offset, offset + 2)
    return { code: 200, count: 7, size: 1, maxSize: 2, hasMore: offset + data.length < 7, data }
  }, { all: true, limit: 2 })
  assert.equal(result.songs.length, 7)
  assert.equal(result.total, 7)
  assert.equal(result.truncated, false)
  assert.deepEqual(calls, [0, 2, 4, 6])
})

test('翻页：上游谎报 hasMore 也不会无限循环', async () => {
  let calls = 0
  const result = await listCloudWith(async (_offset, limit) => {
    calls += 1
    return { code: 200, count: 100000, hasMore: true, data: Array.from({ length: limit }, (_, i) => ({ songId: calls * 1000 + i })) }
  }, { all: true, limit: 500 })
  assert.ok(calls <= 11, `实际翻了 ${calls} 页`)
  assert.ok(result.songs.length <= 5000)
})

test('翻页：空页立刻停（别把接口抽风当成还没翻完）', async () => {
  let calls = 0
  const result = await listCloudWith(async () => {
    calls += 1
    return { code: 200, count: 50, hasMore: true, data: calls === 1 ? [{ songId: 1, songName: 'a' }] : [] }
  }, { all: true, limit: 10 })
  assert.equal(calls, 2)
  assert.equal(result.songs.length, 1)
})

test('非 all 只取一页，并标出 truncated', async () => {
  const result = await listCloudWith(async () => ({
    code: 200, count: 197, hasMore: true, data: [{ songId: 1, songName: 'a' }],
  }), { limit: 30 })
  assert.equal(result.songs.length, 1)
  assert.equal(result.total, 197)
  assert.equal(result.truncated, true)
})
