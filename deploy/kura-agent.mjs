import { Agent } from 'node:https'
import { Duplex } from 'node:stream'
import { connect } from 'node:tls'

// Use only the existing local Kura mapping. No credentials on the outer request.
class KuraAgent extends Agent {
  createConnection(options, done) {
    const ws = new WebSocket('ws://127.0.0.1:9120/mcp')
    ws.binaryType = 'arraybuffer'
    let ready = false
    const timer = setTimeout(()=>fail(new Error('MCP negotiation timed out')),15000)
    function fail(e) {
      clearTimeout(timer)
      if (!ready) { ready = true; done(e) }
      ws.close()
    }
    const stream = new Duplex({
      read(){},
      write(chunk,enc,cb) {
        if(ws.readyState!==WebSocket.OPEN) return cb(new Error('Kura closed'))
        ws.send(chunk);cb()
      },
      destroy(err,cb){ws.close();cb(err)}
    })
    stream.on('error',fail)
    ws.onmessage = event => {
      if (!(event.data instanceof ArrayBuffer)) return fail(new Error('Expected binary TLS data'))
      stream.push(Buffer.from(event.data))
    }
    ws.onerror = ()=>fail(new Error('Kura connection failed'))
    ws.onclose = ()=>{stream.push(null);if(!ready)fail(new Error('Kura disconnected'))}
    ws.onopen = ()=>{
      const secure=connect({socket:stream,servername:'astra-mcp',ca:options.ca,minVersion:'TLSv1.2',rejectUnauthorized:true})
      secure.on('error',fail)
      secure.once('secureConnect',()=>{
        clearTimeout(timer)
        if(ready) return secure.destroy()
        ready=true;done(null,secure)
      })
      secure.once('close',()=>ws.close())
    }
  }
}
export const agent = new KuraAgent({keepAlive:false})
