import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { bounded, worker } from '../src/core/db/deep-check.ts'

test('体检限额必须是范围内的整数', () => {
  assert.equal(bounded(undefined, 96, 512), 96)
  assert.equal(bounded('23', 96, 512), 23)
  for (const x of ['0','-1','1.5','513','x']) assert.throws(() => bounded(x, 96, 512))
})

const available = process.platform === 'linux' && spawnSync('python3', ['-c','import PIL,sqlite3']).status === 0
test('体检忙时推迟、互斥、分批续跑、跳过已验和复核变化，不改原件', { skip: !available }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'astra-deep-'))
  try {
    const body = worker.split("if __name__==")[0]!
    const r = spawnSync('python3',['-c', body + String.raw`
from contextlib import redirect_stdout
def row(p):
 s=p.stat()
 return dict(id=p.name,root=str(home),rel=p.name,dev=s.st_dev,ino=s.st_ino,size=s.st_size,mtime_ms=(s.st_mtime_ns+500000)//1000000,sha256=None)
a=home/'a.jpg'
b=home/'b.jpg'
Image.new('RGB',(4,4)).save(a)
b.write_bytes(b'')
rows=[row(a),row(b)]
def invoke(limit=1,status=False):
 buf=io.StringIO()
 with redirect_stdout(buf):
  try:main(rows,limit,60,status)
  except SystemExit:pass
 return json.loads(buf.getvalue())
idle=lambda:'io'
assert invoke()['deferred']=='io'
idle=lambda:''
busy=lambda:''
with (home/'worker.lock').open('a') as x:
 fcntl.flock(x,fcntl.LOCK_EX)
 assert invoke()['deferred']=='locked'
assert invoke()['processed']=={'ok':1}
assert invoke()['processed']=={'review':1}
assert invoke()['processed']=={}
assert invoke(status=True)['pending']==0
assert b.read_bytes()==b''
Image.new('RGB',(200,200)).save(b)
rows[1]=row(b)
assert invoke()['processed']=={'ok':1}
assert invoke(status=True)['cached']=={'ok':2}
`, dir], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('视频只读取首帧且不计算整片摘要，MP4 检查容器边界', { skip: !available }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'astra-video-'))
  try {
    const r = spawnSync('python3',['-c',worker.split("if __name__==")[0]! + String.raw`
p=home/'short.mp4'
p.write_bytes(bytes.fromhex('000000086d6f6f76000000096d64617400'))
class Decoder:
 def __init__(self,args,**kwargs):
  assert args[args.index('-frames:v')+1]=='1' and '-an' in args
  self.returncode=0
 def communicate(self,timeout):return b'frame=1\nprogress=end\n',b''
 def poll(self):return 0
subprocess.Popen=Decoder
assert check(p,{'sha256':'must not hash video'})[0]=='light'
p.write_bytes(p.read_bytes()[:-1])
assert check(p,{})[0]=='review'
`,dir], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
