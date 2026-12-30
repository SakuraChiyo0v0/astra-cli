import { WebSocketServer, createWebSocketStream } from 'ws'
import { Duplex } from 'node:stream'
import { createServer as createListener, type Server, type Socket } from 'node:net'
import { once } from 'node:events'
import { createServer as createUpgradeServer } from 'node:http'
import { createServer } from 'node:https'
import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { allowedPatterns, openAuth, resolveToken, trustedMode } from './core/auth.ts'
import { admittedService } from './core/mcp-pairing.ts'
import { currentIdentity } from './core/identity.ts'
import {handoff,targetOf} from './core/dispatch.ts'
import { pinnedEntry } from './core/entry.ts'
import { type Command, parseCommandArgs } from './core/command.ts'
import { cliMode, ownerMode, permitted, discover, validateArgs } from './core/mcp-policy.ts'
export { acceptsService } from './core/mcp-pairing.ts'

type Route = (argv: string[]) => Promise<{ command: Command } | null>
function reply(data: unknown, isError = false) {
  const text = JSON.stringify(data)
  if (Buffer.byteLength(text) > 2 * 1024 * 1024)
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: '结果超过 2 MiB，请缩小查询范围或降低 --limit。操作可能已完成，请勿重复提交写入。',
        },
      ],
    }
  return { isError, content: [{ type: 'text' as const, text }] }
}
function execute(
  argv: string[],
  token: string,
  signal: AbortSignal,
  expected: string,
  input?: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [pinnedEntry(), ...argv],
      {
        env: { ...process.env, ASTRA_TOKEN: token, ASTRA_EXPECT_COMMAND: expected },
        windowsHide: true,
        timeout: 105000,
        signal,
        maxBuffer: 2 * 1024 * 1024,
      },
      (err, out) => (out ? resolve(out) : reject(err ?? new Error('Empty response'))),
    )
    // EOF is required even for empty input. A CLI validation failure may close the pipe early.
    child.stdin?.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE') reject(err)
    })
    child.stdin?.end(input)
  })
}
export function tools(
  version: string, pool: Command[], route: Route, token: string, full = false,
  shutdown?: AbortSignal, trusted = false, ownerCaller?: { id: string; tokenId: string },
) {
  const via = ownerCaller ? 'mcp.owner' : trusted ? 'mcp.trusted' : full ? 'mcp.cli' : 'mcp'
  const server = new McpServer({ name: 'astra', version })
  server.registerTool(
    'astra_help',
    {
      description: 'NAS Astra 命令发现。留空列领域，关键词（如抖音、收藏）查命令，完整命令名查参数。',
      inputSchema: { query: z.string().max(100).optional(), offset: z.number().int().nonnegative().optional() },
      annotations: { readOnlyHint: true },
    },
    async ({ query, offset }) => reply(discover(pool, query, offset, full, trusted, !!ownerCaller)),
  )
  server.registerTool(
    'astra_run',
    {
      description: '执行已授权的 NAS Astra 命令。command 例如 douyin collects，args 按 argv 分项。写入、删除、授权等操作需先核实目标与授权。',
      inputSchema: {
        command: z.string().max(80),
        args: z.array(z.string().max(full ? 32768 : 1024)).max(full ? 512 : 32).optional(),
        ...(full ? { stdin: z.string().max(65536).optional().describe('CLI 标准输入文本。请勿在聊天中粘贴凭据。') } : {}),
      },
    },
    async ({ command, args = [], stdin }, extra) => {
      const c = pool.find((x) => x.name === command)
      if (!c || !validateArgs(c, args, full, trusted, !!ownerCaller) || Buffer.byteLength(args.join('\0')) > 256 * 1024)
        return reply({ error: '命令或参数未开放，请查 astra_help' }, true)
      // MCP always returns JSON. Match CLI global flag handling before longest-prefix routing.
      const rest = args.filter(a => a !== '--pretty' && a !== '--table' && a !== '--json')
      const argv = [...command.split(' '), ...rest]
      const routed = await route(argv)
      if (!routed || targetOf(routed.command) !== targetOf(c))
        return reply({ error: '命令或参数未开放，请查 astra_help' }, true)
      try {
        if (args.includes('--json') && c.options?.json) {
          rest.push('--json')
          argv.push('--json')
        }
        parseCommandArgs(c, rest)
      } catch {
        return reply({ error: '参数不符，请查 astra_help' }, true)
      }
      try {
        const result = JSON.parse(
          await execute(argv, token, shutdown ? AbortSignal.any([extra.signal, shutdown]) : extra.signal,
            handoff(c, via, ownerCaller), full ? stdin : undefined),
        )
        if ((command === 'db ping' || command.startsWith('lib ')) && result.data) delete result.data.url
        if (command === 'douyin whoami' && result.data) delete result.data.file
        return reply(result, !result.ok)
      } catch {
        return reply({ error: '调用中断或结果过大，请先核对任务状态' }, true)
      }
    },
  )
  return server
}

export async function serve(version: string, pool: () => Promise<Command[]>, route: Route, signal?: AbortSignal) {
  const { ASTRA_MCP_CERT: cert, ASTRA_MCP_KEY: key, ASTRA_MCP_PRINCIPAL: principal } = process.env
  if (!cert || !key || !principal) throw new Error('Set ASTRA_MCP_CERT, ASTRA_MCP_KEY and ASTRA_MCP_PRINCIPAL')
  const tls = { cert: readFileSync(cert), key: readFileSync(key), minVersion: 'TLSv1.2' as const }
  const shutdown = new AbortController()
  let active = 0
  const http = createServer(
    tls,
    async (req, res) => {
      function stop(status: number) {
        res.writeHead(status)
        res.end()
      }
      if (signal?.aborted) return stop(503)
      if (req.url !== '/mcp') return stop(404)
      if (req.headers.origin !== undefined) return stop(403)
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        return stop(405)
      }
      const token = /^Bearer (astra_[a-f0-9]{64})$/.exec(req.headers.authorization ?? '')?.[1]
      if (!token) return stop(401)
      if (active >= 6) return stop(429)
      active++
      try {
        const who = await resolveToken(db, token)
        if (!who || !(await admittedService(db, principal, who.principal, who.tokenId))) return stop(401)
        const grants = await allowedPatterns(db, who.principal)
        const owner = ownerMode(grants)
        const host = currentIdentity()
        if (owner && (host.kind !== 'owner' || host.source !== 'file')) return stop(403)
        const server = tools(version, permitted(await pool(), grants), route, token, cliMode(grants),
          shutdown.signal, trustedMode(grants), owner ? { id: who.principal.id, tokenId: who.tokenId } : undefined)
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        })
        res.once('close', () => {
          void server.close()
        })
        await server.connect(transport)
        await transport.handleRequest(req, res)
      } catch {
        if (!res.headersSent) stop(500)
        else res.end()
      } finally {
        active--
      }
    },
  )
  http.requestTimeout = 15000
  http.maxConnections = 32
  const port = Number(process.env.ASTRA_MCP_PORT ?? 9120)
  const host = process.env.ASTRA_MCP_HOST ?? '127.0.0.1'
  const db = await openAuth()

  // 只跟踪真正监听端口的服务器，覆盖 TLS 握手、长连接和 WebSocket 的底层套接字。
  async function listen(listener: Server) {
    const sockets = new Set<Socket>()
    listener.on('connection', (socket) => {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    })
    try {
      signal?.throwIfAborted()
      listener.listen(port, host)
      await once(listener, 'listening')
    } catch (error) {
      await db.conn.close()
      throw error
    }
    const stop = () => {
      const disconnect = () => {
        shutdown.abort()
        for (const socket of sockets) socket.destroy()
      }
      const deadline = setTimeout(disconnect, 3000)
      deadline.unref()
      listener.close(() => {
        clearTimeout(deadline)
        shutdown.abort()
        void db.conn.close().catch(() => { process.exitCode = 1 })
      })
      if (active === 0) disconnect()
    }
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  }
  if (process.env.ASTRA_MCP_TLS_UPGRADE !== '1') {
    return listen(http)
  }
  // HTTP-only service discovery can negotiate TLS; never handle plaintext MCP.
  const negotiation = createUpgradeServer({maxHeaderSize: 8192}, (_req,res) => {
    res.writeHead(426, {Connection:'close',Upgrade:'websocket'}).end()
  })
  const frames = new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:1024*1024})
  negotiation.on('upgrade', (req,socket,head) => {
    if (req.url !== '/mcp' || req.headers.origin || req.headers.authorization ||
        req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.destroy()
      return
    }
    frames.handleUpgrade(req,socket,head,ws => {
      const timer = setTimeout(()=>ws.terminate(),120000)
      timer.unref()
      ws.once('close',()=>clearTimeout(timer))
      const stream = createWebSocketStream(ws)
      stream.on('error',()=>ws.terminate())
      http.emit('connection',stream)
    })
  })
  const listener = createListener(socket => {
    socket.on('error', () => socket.destroy())
    socket.setTimeout(15000, () => socket.destroy())
    socket.once('data',chunk => {
      socket.setTimeout(0)
      socket.pause()
      socket.unshift(chunk)
      if (chunk[0] === 22) {
        // TLS needs the buffered ClientHello as well as future network bytes.
        const stream = Duplex.from({readable:socket, writable:socket})
        stream.on('error', () => socket.destroy())
        http.emit('connection',stream)
      } else {
        negotiation.emit('connection',socket)
        socket.resume()
      }
    })
  })
  listener.maxConnections = 32
  return listen(listener)
}
