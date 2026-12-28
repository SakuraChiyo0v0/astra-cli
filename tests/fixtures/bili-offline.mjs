// 仅由跨仓验收脚本使用。所有 fetch 都在进程内结束，未列出的地址一律报错。
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const root = process.env.ASTRA_BILI_TEST
if (!root || !existsSync(join(root, 'fixture.json'))) throw new Error('需要隔离的 B 站测试目录')
const base = 'BV1Test00001'
const json = (data, status = 200) => Response.json({ code: 0, data }, { status })
const keys = {
  img_url: 'https://i.hdslb.com/0123456789abcdef0123456789abcdef.png',
  sub_url: 'https://i.hdslb.com/fedcba9876543210fedcba9876543210.png',
}
const event = (name, data = {}) =>
  appendFileSync(join(root, 'events.ndjson'), JSON.stringify({ name, ...data }) + '\n')
let delta = 0
globalThis.fetch = async (url, options = {}) => {
  const { hostname, pathname, searchParams: q } = new URL(url)
  const cfg = JSON.parse(readFileSync(join(root, 'fixture.json'), 'utf8'))
  const cookie = new Headers(options.headers).get('cookie') ?? ''
  const logged = cookie.includes('SESSDATA=')
  const uid = Number(/DedeUserID=(\d+)/.exec(cookie)?.[1] ?? 0)
  const fail = (kind) => {
    event('unexpected', { kind })
    throw new Error('未匹配隔离夹具 ' + kind)
  }
  if (logged && (hostname !== 'api.bilibili.com' || options.redirect !== 'error') && !cfg.legacy)
    return fail('凭据越界')
  if (hostname === 'receiver.invalid') {
    const text = JSON.parse(options.body).content?.text ?? ''
    event(text.includes('订阅更新') ? 'subscription-notice' : 'job-notice')
    return json({})
  }
  if (hostname === 'media.bilivideo.com') {
    if (cfg.blockMedia && (!cfg.onlyPage || String(cfg.onlyPage) === q.get('cid'))) {
      event('held')
      try {
        for (let i = 0; i < 500 && !existsSync(join(root, 'go')); i++)
          await delay(50, undefined, { signal: options.signal })
      } catch (error) {
        if (options.signal?.aborted) event('media-aborted')
        throw error
      }
    }
    if (cfg.failMedia) return new Response(null, { status: 403 })
    return new Response(readFileSync(join(root, pathname === '/video' ? 'silent.mp4' : 'silent.m4a')))
  }
  const id = q.get('bvid') ?? base
  const item = {
    bvid: id,
    aid: 11,
    title: '小行星 ' + id.slice(-2),
    desc: '离线测试',
    duration: 2,
    owner: { mid: 9, name: '测试作者' },
    pubdate: 1700000000,
    pages: [
      { cid: 101, page: 1, part: '上篇', duration: 1 },
      { cid: 102, page: 2, part: '下篇', duration: 1 },
    ],
  }
  const list = [base, ...(cfg.fresh ? ['BV1Test00002'] : [])].map((bvid) => ({
    bvid,
    title: '小行星 ' + bvid.slice(-2),
    duration: 2,
  }))
  switch (pathname) {
    case '/x/passport-login/web/qrcode/generate':
      return json({ url: 'https://example.invalid/qr', qrcode_key: 'fixture-qr' })
    case '/x/passport-login/web/qrcode/poll': {
      if (cfg.pending) return json({ code: 86101, message: '等待扫码' })
      const reply = json({ code: 0, url: 'https://example.invalid/?DedeUserID=' + cfg.uid })
      reply.headers.append('set-cookie', 'SESSDATA=' + cfg.fake + '; Path=/; HttpOnly')
      reply.headers.append('set-cookie', 'bili_jct=' + cfg.fake + '; Path=/')
      return reply
    }
    case '/x/web-interface/nav':
      return json({
        isLogin: logged && !cfg.invalid,
        mid: uid || null,
        uname: '测试账号' + uid,
        vipStatus: 1,
        wbi_img: keys,
      })
    case '/x/web-interface/view':
      event('view', { logged })
      if (cfg.holdView) {
        for (let i = 0; i < 500 && !existsSync(join(root, 'release-view')); i++) await delay(50)
      }
      if (cfg.missing) return Response.json({ code: -404, message: '不存在' })
      return json(item)
    case '/x/player/wbi/playurl':
      return json({
        quality: 80,
        accept_quality: [80, 64],
        dash: {
          video: [
            {
              id: 80,
              codecs: 'avc1',
              baseUrl: 'https://media.bilivideo.com/video?cid=' + q.get('cid'),
              bandwidth: 1000,
              width: 160,
              height: 96,
            },
          ],
          audio: [
            {
              id: 30280,
              codecs: 'mp4a',
              baseUrl: 'https://media.bilivideo.com/audio?cid=' + q.get('cid'),
              bandwidth: 128,
            },
          ],
        },
      })
    case '/x/player/wbi/v2':
      return json({
        subtitle: {
          subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//i.hdslb.com/sample.srt.json' }],
        },
      })
    case '/sample.srt.json':
      return Response.json({ body: [{ from: 0, to: 0.9, content: '隔离测试' }] })
    case '/x/v1/dm/list.so':
      return new Response('<i><d p="0.1,1,25,16777215,1,0,abc,1">测试</d></i>')
    case '/x/web-interface/wbi/search/type':
      event('search', { page: q.get('page'), logged })
      return json({
        result: cfg.empty
          ? []
          : list.map((x) => ({
              ...x,
              title: '<em class="keyword">' + x.title + '</em>',
              author: '作者',
              mid: 9,
              play: 12,
              duration: '00:02',
            })),
      })
    case '/x/web-interface/history/cursor': {
      if (!logged) return fail('历史缺少账号')
      if (cfg.cursorError && q.has('max')) return Response.json({ code: -500 })
      const row = {
        view_at: 1700000000,
        history: { business: 'archive', oid: 9, bvid: base },
        title: '历史_' + uid + '%',
        author_name: '作者',
        progress: 1,
      }
      return json({ list: [row, row], cursor: { max: cfg.cursorError ? 1 : 0, view_at: row.view_at } })
    }
    case '/x/v3/fav/folder/created/list-all':
      return json({ list: [{ id: 12, title: '本地收藏', media_count: list.length }] })
    case '/x/v3/fav/resource/list':
      return json({ info: { title: '本地收藏', media_count: list.length + delta }, medias: list, has_more: false })
    case '/x/v3/fav/resource/ids':
      return json([])
    case '/x/v3/fav/folder/add':
    case '/x/v3/fav/folder/del':
    case '/x/v3/fav/resource/deal': {
      if (!logged || options.method !== 'POST' || new URLSearchParams(options.body).get('csrf') !== cfg.fake)
        return fail('收藏未授权')
      event('favorite-write', { path: pathname })
      if (pathname.endsWith('/deal')) delta = new URLSearchParams(options.body).get('add_media_ids') ? 1 : -1
      return json({ id: 12 }, cfg.rejectWrite ? 503 : 200)
    }
    case '/x/relation/tags':
      return json([{ tagid: 1, name: '测试', count: 1 }])
    case '/x/relation/tag':
      return json([{ mid: 9, uname: '测试作者' }])
    default:
      return fail(hostname + pathname)
  }
}
