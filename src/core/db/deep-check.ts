import { spawn } from 'node:child_process'
import { homePath } from '../paths.ts'
import { invalidInput, AstraError } from '../errors.ts'
import type { Database } from './index.ts'

// 随 CLI 版本一起打包，不依赖源码目录或额外的 NAS 服务。
export const worker = String.raw`import os,sys,time,fcntl,json,sqlite3,hashlib,zipfile,io,stat,subprocess,signal,collections,shutil
from pathlib import Path
from PIL import Image
os.umask(0o077)
home=Path(sys.argv[1])
home.mkdir(mode=0o700,parents=True,exist_ok=True)
def finish(**x):
 print(json.dumps(x,ensure_ascii=False),flush=True)
 sys.exit(0)
def busy():
 mem=int(Path('/proc/meminfo').read_text().split('MemAvailable:')[1].split()[0])
 pressure=float(Path('/proc/pressure/io').read_text().split('full avg10=')[1].split()[0])
 if mem<1048576:return 'memory'
 if os.getloadavg()[0]>os.cpu_count()*0.95:return 'load'
 if pressure>=60:return 'io'
 return ''
def cpu():
 a=list(map(int,Path('/proc/stat').read_text().splitlines()[0].split()[1:9]))
 return sum(a),sum(a)-a[3]-a[4]
def idle():
 reason=busy()
 if reason:return reason
 a,b=cpu();time.sleep(1);c,d=cpu()
 return 'cpu' if (d-b)>0.4*(c-a) else ''
def signature(r):
 return json.dumps([r['root'],r['rel'],str(r['dev']),str(r['ino']),str(r['size']),str(r['mtime_ms']),r['sha256']],ensure_ascii=False)
def checkstat(p,r):
 st=p.lstat()
 if stat.S_ISDIR(st.st_mode):return 'directory'
 if not stat.S_ISREG(st.st_mode) or p.resolve()!=p:raise OSError('unsafe path')
 if (str(st.st_dev),str(st.st_ino),str(st.st_size),str((st.st_mtime_ns+500000)//1000000))!=tuple(str(r[k]) for k in ['dev','ino','size','mtime_ms']):raise OSError('inventory changed')
 return st
def image(b):
 with Image.open(io.BytesIO(b)) as im:
  if im.format=='PNG':im.verify()
 with Image.open(io.BytesIO(b)) as im:
  for i in range(getattr(im,'n_frames',1)):
   im.seek(i);im.load()
def mp4_bounds(p):
 size=p.stat().st_size
 with p.open('rb') as fp:
  offset=0;types=set()
  while offset<size:
   fp.seek(offset);h=fp.read(8)
   if len(h)!=8:return False
   n=int.from_bytes(h[:4],'big');types.add(h[4:])
   header=8
   if n==1:
    n=int.from_bytes(fp.read(8),'big');header=16
   elif n==0:n=size-offset
   if n<header or offset+n>size:return False
   offset+=n
 return {b'moov',b'mdat'}<=types

def decode(p,video):
 args=['ffmpeg','-nostdin','-v','error','-stats_period','60','-progress','pipe:1','-threads','3','-err_detect','crccheck+bitstream+buffer','-protocol_whitelist','file','-i',str(p)]
 args+=['-map','0:V:0','-frames:v','1','-an'] if video else ['-map','0:a']
 args+=['-abort_on','empty_output_stream','-f','null','-']
 proc=subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 started=time.monotonic()
 try:
  while True:
   try:
    out,err=proc.communicate(timeout=20)
    break
   except subprocess.TimeoutExpired:
    if time.monotonic()-started>(45 if video else 14400):
     proc.kill();proc.communicate();return 'retry','timeout'
    if busy():
     proc.send_signal(signal.SIGSTOP)
     try:
      for _ in range(30):
       time.sleep(10)
       if not busy():break
      else:
       proc.kill();proc.communicate();return 'retry','busy'
     finally:proc.send_signal(signal.SIGCONT)
 finally:
  if proc.poll() is None:proc.kill();proc.wait()
 frames=[int(v.split(b'=')[1]) for v in out.splitlines() if v.startswith(b'frame=')]
 n=frames[-1] if frames else 0
 if proc.returncode<0:return 'retry','decoder interrupted'
 if proc.returncode or err or b'progress=end' not in out or (video and n<=0):
  return 'review',str(proc.returncode)+' '+err[:300].decode(errors='replace').replace(str(p),p.name)
 return ('light','first frame') if video else ('ok','audio')
def check(p,r):
 e=p.suffix.lower()
 if not p.stat().st_size:return 'review','empty'
 if e in ('.mp4','.mkv','.mov','.flv','.webm'):
  if e=='.mp4' and not mp4_bounds(p):return 'review','mp4 bounds'
  return decode(p,True)
 if r['sha256']:
  with p.open('rb') as f:
   if hashlib.file_digest(f,'sha256').hexdigest()!=r['sha256']:return 'review','sha256'
 if e in ('.flac','.ogg','.mp3','.m4a'):return decode(p,False)
 if e in ('.jpg','.jpeg','.webp','.png','.bin','.gif'):image(p.read_bytes())
 elif e in ('.cbz','.zip','.epub'):
  with zipfile.ZipFile(p) as z:
   if not z.namelist() or z.testzip():return 'review','zip crc'
   if e=='.epub' and 'META-INF/container.xml' not in z.namelist():return 'review','epub'
   if e=='.cbz':
    for f in z.namelist():
     if f.lower().endswith(('.jpg','.jpeg','.png','.webp','.gif')):image(z.read(f))
 else:return 'review','unsupported'
 return 'ok',e
def main(rows,limit,seconds,status):
 lock=(home/'worker.lock').open('a')
 if not status:
  try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  except BlockingIOError:finish(deferred='locked')
  if not shutil.which('ffmpeg'):raise RuntimeError('missing ffmpeg')
  os.nice(15)
 db=sqlite3.connect(home/'checks.sqlite',timeout=15)
 db.execute('create table if not exists results(id text primary key,sig text,kind text,state text,detail text,at integer)')
 seen={k:(sig,state,at) for k,sig,state,at in db.execute('select id,sig,state,at from results')}
 todo=[];totals=collections.Counter();issues=[]
 for r in rows:
  k=r['id'];sig=signature(r)
  old=seen.get(k)
  if old and old[0]==sig and old[1]!='retry':
   totals[old[1]]+=1
   if old[1]=='review':issues.append(k)
  else:todo.append((old[2] if old else 0,r,sig))
 if status:
  active=False
  try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  except BlockingIOError:active=True
  finish(records=len(rows),cached=totals,pending=len(todo),reviewIds=issues[:100],active=active)
 end=time.monotonic()+seconds
 done=collections.Counter();reason='';recent=[]
 for _,r,sig in sorted(todo,key=lambda x:x[0]):
  if sum(done.values())>=limit or time.monotonic()>end:break
  if not done or sum(done.values())%12==0:
   reason=idle()
  else:reason=busy()
  if reason:break
  p=Path(r['root'])/r['rel']
  try:
   if Path(r['rel']).is_absolute() or '..' in Path(r['rel']).parts or not p.is_relative_to(Path(r['root'])):raise OSError('outside root')
   before=checkstat(p,r)
   if before=='directory':
    state,detail=('directory','') if any(p.iterdir()) else ('review','empty directory')
   else:
    try:state,detail=check(p,r)
    except (ValueError,zipfile.BadZipFile,Image.DecompressionBombError,SyntaxError,EOFError,RuntimeError) as ex:state,detail='review',type(ex).__name__
    after=checkstat(p,r)
    if before.st_mtime_ns!=after.st_mtime_ns or before.st_ctime_ns!=after.st_ctime_ns:raise OSError('changed')
  except OSError as ex:
   state,detail=('review',type(ex).__name__) if isinstance(ex,Image.UnidentifiedImageError) else ('retry',str(ex)[:180])
  done[state]+=1
  if state in ('review','retry') and len(recent)<20:recent.append((r['id'],state,detail[:100]))
  with db:
   db.execute('insert into results values(?,?,?,?,?,?) on conflict(id) do update set sig=excluded.sig,kind=excluded.kind,state=excluded.state,detail=excluded.detail,at=excluded.at',(r['id'],sig,p.suffix.lower(),state,detail,int(time.time())))
  if state=='retry' and detail=='busy':reason='busy';break
 finish(records=len(rows),cached=totals,processed=done,issues=recent,deferred=reason,pending=len(todo)-sum(done.values())+done['retry'])
if __name__=='__main__':main(json.load(sys.stdin),int(sys.argv[2]),int(sys.argv[3]),sys.argv[4]=='status')
`

export function bounded(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || !/^\d+$/.test(value) || +value < 1 || +value > max)
    throw invalidInput('请输入 1 到 ' + max + ' 的整数')
  return +value
}

export async function deepCheck(db: Database, limit: number, minutes: number, status: boolean): Promise<Record<string, unknown>> {
  if (process.platform !== 'linux') throw new AstraError('CONFIG', '深度体检需要 Linux、Python 3.11+、Pillow、ionice 和 FFmpeg')
  const rows = await db.conn.query(
    `select f.id,r.abs_path as root,f.rel_path as rel,f.sha256,f.size,f.dev,f.ino,f.mtime_ms
     from files f join roots r on r.id=f.root_id
     where f.state='present' and r.archived_at is null order by f.size,f.id`)
  return new Promise((resolve, reject) => {
    const child = spawn('ionice', ['-c3', 'python3', '-c', worker, homePath('deep'),
      String(limit), String(minutes * 60), status ? 'status' : 'run'], { stdio: 'pipe' })
    let out = '', err = ''
    child.stdout.on('data', b => { out += b })
    child.stderr.on('data', b => { err = (err + b).slice(-800) })
    child.once('error', reject)
    child.stdin.on('error', e => { if ((e as NodeJS.ErrnoException).code !== 'EPIPE') reject(e) })
    child.once('close', code => {
      if (code !== 0) return reject(new AstraError('DEEP_CHECK', '深度体检失败 ' + err))
      try { resolve(JSON.parse(out)) } catch (e) { reject(e) }
    })
    child.stdin.end(JSON.stringify(rows))
  })
}
