import { request } from 'node:https'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const ca = readFileSync(new URL('./cert.pem', import.meta.url))
const token = execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
  ['-NoProfile', '-NonInteractive', '-Command',
   '$ErrorActionPreference="Stop"; $env:PSModulePath="$PSHOME/Modules"; $s=Get-Content -LiteralPath ./token.dpapi | ConvertTo-SecureString; [Net.NetworkCredential]::new("",$s).Password'],
  {cwd:import.meta.dirname, windowsHide:true, encoding:'utf8'}).trim()
if (!/^astra_[a-f0-9]{64}$/.test(token)) throw Error('Invalid Astra credential')
const host = readFileSync(new URL('./host.txt', import.meta.url),'utf8').trim()
// Only the office Kura route negotiates TLS over WebSocket.
const agent = host === '127.0.0.1' ? (await import('./kura-agent.mjs')).agent : undefined
const write = msg => process.stdout.write(JSON.stringify(msg)+'\n')
createInterface({input:process.stdin}).on('line', line => {
  const {id} = JSON.parse(line)
  let done = false
  function fail(message) {
    if (!done && id !== undefined) write({jsonrpc:'2.0',id,error:{code:-32001,message}})
    done = true
  }
  const req = request({agent,hostname:host, port:9120, servername:'astra-mcp', ca, method:'POST', path:'/mcp',
    headers:{Authorization:'Bearer '+token, Accept:'application/json, text/event-stream',
      'Content-Type':'application/json','Content-Length':Buffer.byteLength(line)}}, res => {
    let body=''
    res.setEncoding('utf8')
    res.on('data',part=>{body+=part})
    res.on('error',()=>fail('Astra interrupted'))
    res.on('end',()=>{
      if(done || id===undefined) return
      if(res.statusCode!==200) return fail('Astra HTTP '+res.statusCode)
      try { const value=JSON.parse(body); if(value.id!==id) return fail('Invalid ID'); write(value); done=true }
      catch {fail('Invalid Astra response')}
    })
  })
  req.setTimeout(110000,()=>req.destroy())
  req.on('error',e=>fail('Astra connection failed: '+e.code))
  req.end(line)
})
