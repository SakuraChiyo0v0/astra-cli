/** 仅由 verify-domain-jobs.mjs 的隔离进程预载。所有业务请求本地响应，网络套接字一律拒绝。 */
import { Socket } from 'node:net'
import { Socket as Datagram } from 'node:dgram'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = process.env.ASTRA_DOMAIN_TEST
if (
  !root ||
  ![join(root, 'host'), join(root, 'pg-host')].includes(process.env.ASTRA_HOME) ||
  !existsSync(join(root, 'offline'))
)
  throw new Error('需要隔离测试目录')
const log = (name) => appendFileSync(join(root, 'events'), name + '\n')
function denied() {
  log('network-blocked')
  throw new Error('禁止测试进程外联')
}
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0] : args
  const { host, port } = typeof first[0] === 'object' ? first[0] : { port: first[0], host: first[1] }
  if (
    process.env.ASTRA_DOMAIN_TEST_PG &&
    host === '127.0.0.1' &&
    String(port) === process.env.ASTRA_DOMAIN_TEST_PG
  )
    return Reflect.apply(connect, this, args)
  denied()
}
Datagram.prototype.connect = denied
Datagram.prototype.send = denied

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const path = url.pathname
  if (path === '/api/v3/song/detail') {
    log('music-details')
    const songs = JSON.parse(url.searchParams.get('c')).map(({ id }) => ({
      id,
      name: '静音' + id,
      ar: [{ name: '测试' }],
      dt: 1000,
    }))
    return Response.json({ code: 200, songs })
  }
  const book = /^\/books-(\d+)$/.exec(path)?.[1]
  if (book) {
    log('book-' + book)
    const subscribed = book.startsWith('43')
    const update = existsSync(join(root, 'advance-' + book))
    if (subscribed && update && process.argv.includes('subscribe')) {
      log('subscription-' + book)
      for (let i = 0; i < 150 && !existsSync(join(root, 'both-' + book)); i++) await delay(100)
    }
    const second = !subscribed || update ? `<a href="/chapters-${book}2">乙</a>` : ''
    return new Response(`<title>测试书${book}</title><div>作者<a>测试</a></div>
      <a href="/chapters-${book}1">甲</a>${second}`)
  }
  const chapter = /^\/chapters-(\d+)$/.exec(path)?.[1]
  if (chapter) {
    log('chapter-' + chapter)
    if (chapter === '41012' && !existsSync(join(root, 'retry'))) return new Response('<article></article>')
    if (chapter.startsWith('43') && chapter.endsWith('2') && !existsSync(join(root, 'retry-' + chapter)))
      return new Response('<article></article>')
    if (chapter.startsWith('42')) {
      const gate = join(root, 'release-' + chapter.slice(0, 4))
      try {
        for (let i = 0; i < 500 && !existsSync(gate); i++) await delay(100, undefined, { signal: init?.signal })
      } catch (error) {
        if (init?.signal?.aborted) log('aborted-' + chapter)
        throw error
      }
    }
    return new Response(`<article class="card mb-4"><p>这是离线生成的测试段落${chapter}。</p></article>`)
  }
  if (path === '/api/query') {
    const { query, variables } = JSON.parse(String(init?.body))
    if (query.includes('comicById')) {
      log('comic')
      return Response.json({
        data: {
          comicById: {
            id: variables.id,
            title: '测试画册',
            status: 'END',
            authors: [{ name: '测试' }],
            categories: [],
          },
          chaptersByComicId: [{ id: '77', serial: '1', type: 'book', size: 1 }],
        },
      })
    }
    if (query.includes('imagesByChapterId'))
      return Response.json({ data: { imagesByChapterId: [{ kid: 'test' }] } })
    if (query.includes('getImageLimit'))
      return Response.json({ data: { getImageLimit: { limit: 9, usage: 1, resetInSeconds: 120 } } })
  }
  if (path === '/api/image/test') {
    log('drawing')
    return new Response(readFileSync(join(root, 'page.png')), { headers: { 'content-type': 'image/png' } })
  }
  log('unexpected-fetch')
  throw new Error('测试请求未声明')
}
