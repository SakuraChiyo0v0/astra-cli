#!/opt/hermes/.venv/bin/python3
"""panbatch init NAME < private.json | run NAME | status NAME"""
import fcntl, subprocess, shutil, traceback
import requests, json, re, sys, os, time
from pathlib import Path

NAS_DIR = os.getenv("PANBATCH_DIRECTORY", "/volume1/VRChat")
os.umask(63)
action, name = sys.argv[1:]
if not re.fullmatch('[a-zA-Z0-9_-]{1,48}', name):
    sys.exit('invalid job')
job = Path.home() / 'baidu-jobs' / name
cfg = job / 'job.json'
state = job / 'state.json'

def safe(n):
    if not n or len(n.encode()) > 255 or n in ('.', '..') or ('/' in n) or ('\\' in n) or ('\x00' in n):
        raise ValueError('name')
    return n
if action == 'init':
    data = json.load(sys.stdin)
    safe(data['folder'])
    if not re.fullmatch('https://pan\\.baidu\\.com/s/1[\\w-]+', data['url']):
        sys.exit('invalid share')
    job.mkdir(parents=True, exist_ok=False)
    with cfg.open('x') as f:
        json.dump(data, f)
    sys.exit()
if action == 'status':
    print(state.read_text() if state.exists() else 'not started')
    sys.exit()
if action != 'run':
    sys.exit(__doc__)
lock = (job / 'lock').open('a')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
data = json.loads(cfg.read_text())
base = '/' + safe(data['folder'])
out = Path(os.getenv('PANBATCH_MOUNT', '/host-root')) / NAS_DIR.lstrip('/') / data['folder']
if out.is_symlink():
    raise ValueError('link')
status = {}

def report(**kw):
    status.update(kw, updated=time.strftime('%F %T'))
    tmp = state.with_suffix('.new')
    tmp.write_text(json.dumps(status, ensure_ascii=False))
    tmp.replace(state)

def failure(t, e, tb):
    report(stage='failed', reason=str(e)[:130] if type(e) is RuntimeError else t.__name__, line=traceback.extract_tb(tb)[-1].lineno)
sys.excepthook = failure
report(stage='login')
manifest = job / 'files.json'
if manifest.exists():
    files = json.loads(manifest.read_text())
    report(files=len(files), size=sum((x[1] for x in files)))
else:
    s = requests.Session()
    from urllib3.util.retry import Retry
    s.mount('https://', requests.adapters.HTTPAdapter(max_retries=Retry(total=3, allowed_methods={'GET'}, backoff_factor=1, status_forcelist=[502, 503, 504])))
    c = json.loads(Path.home().joinpath('.config/BaiduPCS-Go/pcs_config.json').read_text())
    u = next((x for x in c['baidu_user_list'] if x['uid'] == c['baidu_active_uid']))
    for k in ['BDUSS', 'STOKEN', 'BAIDUID']:
        s.cookies.set(k, u[k.lower()], domain='pan.baidu.com', secure=True)
    host = 'https://pan.baidu.com'
    key = data['url'].split('/s/1')[1]
    url = host + '/s/1' + key
    s.headers.update({'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Referer': url})

    def api(p, data=None, **params):
        r = s.request('POST' if data is not None else 'GET', host + p, params=dict(web=1, clienttype=0, app_id=250528, **params), data=data, timeout=9)
        if not r.text.lstrip().startswith('{'):
            raise RuntimeError((p, r.status_code))
        j = r.json()
        if j.get('errno', 0):
            raise RuntimeError((p, j.get('errno')))
        return j
    s.get(url, timeout=6)
    if data.get('pwd'):
        v = api('/share/verify', {'pwd': data.get('pwd', '')}, surl=key)
    html = s.get(url, timeout=8).content.decode('utf8')

    def field(k):
        return json.JSONDecoder().raw_decode(html.split('"' + k + '":', 1)[1])[0]
    sid, uk, root = map(field, ('shareid', 'share_uk', 'file_list'))

    def children(p):
        seen = set()
        for page in range(1, 10001):
            a = api('/share/list', uk=uk, shareid=sid, dir=p, page=page, num=100, order='name', desc=0)['list']
            for entry in a:
                if entry['fs_id'] in seen:
                    raise RuntimeError('share pagination')
                seen.add(entry['fs_id'])
                yield entry
            if len(a) < 100:
                return
        raise RuntimeError('share limit')
    token = api('/api/gettemplatevariable', fields='["bdstoken"]')['result']['bdstoken']

    def mkdir(p):
        return api('/api/create', {'path': p, 'isdir': 1, 'block_list': '[]'}, a='commit', bdstoken=token)

    def transfer(items, dest):
        return api('/share/transfer', {'fsidlist': json.dumps([int(i['fs_id']) for i in items]), 'path': dest}, shareid=sid, **{'from': uk}, bdstoken=token, ondup='fail')

    def listing(p):
        result = {}
        for page in range(1, 10001):
            a = api('/api/list', dir=p, num=100, page=page, order='name', desc=0)['list']
            for i in a:
                k = safe(i['server_filename'])
                if k in result:
                    raise RuntimeError('invalid pagination')
                result[k] = i
            if len(a) < 100:
                return result
        raise RuntimeError('list limit')

    def batches(rows):
        dirs = [i for i in rows if i['isdir']]
        files = [i for i in rows if not i['isdir']]
        for d in dirs:
            yield [d]
        for i in range(0, len(files), 50):
            yield files[i:i + 50]

    def put(rows, p):
        report(stage='compare', path=p)
        known = listing(p)
        for group in batches(rows):
            todo = []
            for i in group:
                n = safe(i['server_filename'])
                dst = p + '/' + n
                if n in known:
                    if bool(known[n]['isdir']) != bool(i['isdir']) or (not i['isdir'] and known[n]['size'] != i['size']):
                        raise RuntimeError('conflict')
                    if i['isdir'] and dst not in done:
                        put(list(children(i['path'])), dst)
                        done.add(dst)
                        checkpoint.write_text(json.dumps(sorted(done)))
                else:
                    todo.append(i)
            if todo:
                send(todo, p)

    def send(a, p):
        dst = p + '/' + safe(a[0]['server_filename'])
        report(stage='transfer', path=dst, batch=len(a))
        time.sleep(0.5)
        try:
            r = transfer(a, p)
            if r.get('task_id') or any((x.get('errno') for x in r.get('info', []))):
                raise RuntimeError('check pending transfer')
        except RuntimeError as e:
            if e.args[0] not in [('/share/transfer', x) for x in (-33, 12, 120, 130)]:
                raise
            if len(a) > 1:
                m = len(a) // 2
                put(a[:m], p)
                put(a[m:], p)
                return
            if not a[0]['isdir']:
                raise
            sub = list(children(a[0]['path']))
            if not sub:
                raise
            if a[0]['server_filename'] not in listing(p):
                mkdir(dst)
            put(sub, dst)
        if a[0]['isdir']:
            done.add(dst)
            checkpoint.write_text(json.dumps(sorted(done)))
    checkpoint = job / 'saved.json'
    done = set(json.loads(checkpoint.read_text())) if checkpoint.exists() else set()
    marker = job / 'started'
    if base[1:] not in listing('/'):
        mkdir(base)
    elif not marker.exists() and (not checkpoint.exists()):
        raise RuntimeError('cloud folder already exists')
    marker.touch()
    rows = list(children(root[0]['path'])) if len(root) == 1 and root[0]['isdir'] else root
    if not rows:
        raise RuntimeError('empty share')
    put(rows, base)
    report(stage='inventory', top=len(rows))
    files = []

    def walk(p):
        report(path=p)
        for n, i in listing(p).items():
            q = p + '/' + n
            if i['isdir']:
                walk(q)
            else:
                files.append([q, int(i['size']), i.get('md5', '')])
        report(dirs=status.get('dirs', 0) + 1, files=len(files), size=sum((x[1] for x in files)))
    walk(base)
    if not files:
        raise RuntimeError('empty')
    if data.get('dedup'):
        seen=set()
        unique=[]
        for entry in files:
            _,length,digest=entry
            if not digest or (length,digest) not in seen:
                unique.append(entry)
                seen.add((length,digest))
        files=unique
    tmp=job/'files.new'
    tmp.write_text(json.dumps(files))
    tmp.replace(manifest)
    report(files=len(files),size=sum(n for _,n,_ in files))

if data.get('save_only') and not (job/'download').exists():
    report(stage='saved')
    sys.exit()


def local(q):
    if not q.startswith(base + '/'):
        raise ValueError('bad path')
    p = out
    for n in q[len(base) + 1:].split('/'):
        p = p / safe(n)
        if p.is_symlink():
            raise RuntimeError('link')
    return p

def valid(p, size):
    return p.is_file() and p.stat().st_size == size and (not Path(str(p) + '.BaiduPCS-Go-downloading').exists())

def download(q, size, source=None):
    p = local(q)
    if valid(p, size):
        return True
    if shutil.disk_usage(out).free < size + 10 * 1024 ** 3:
        raise RuntimeError('NAS full')
    p.parent.mkdir(parents=True, exist_ok=True)
    gate = ['python3', '-IB', '/opt/data/bin/nas_heavy.py', '--']
    if source and valid(source, size) and not p.exists():
        import uuid
        tmp = p.parent / ('.copy-' + uuid.uuid4().hex)
        try:
            subprocess.run(gate + ['cp', '--reflink=auto', '--', str(source), str(tmp)],check=True)
            if not valid(tmp, size):
                raise RuntimeError('copy size mismatch')
            os.link(tmp, p)
            return True
        finally:
            tmp.unlink(missing_ok=True)
    if any(ch in q for ch in '*?[]'):
        tmp = job / 'literal.part'
        r = subprocess.run(gate + ['/opt/data/.local/bin/astra','cloud','get',q,'--drive','baidu','--out',str(tmp)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        if r.returncode or not valid(tmp,size) or p.exists():
            return False
        shutil.copyfile(tmp,p)
        tmp.unlink()
        return valid(p,size)
    cmd = ['python3', '-IB', '/opt/data/bin/nas_heavy.py', '--', '/opt/data/.local/bin/BaiduPCS-Go', 'download', '--saveto', str(p.parent), '--retry', '2', q]
    r = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return r.returncode == 0 and valid(p, size)
out.mkdir(exist_ok=True)
errors = []
(job/'errors.json').write_text('[]')
sources = {}
count = total = reused = 0
# Reattach to an in-flight download when replacing the scheduler.
def in_flight(q):
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            args = (proc/'cmdline').read_bytes().split(b'\0')
        except OSError:
            continue
        if args[:2] == [b'/opt/data/.local/bin/BaiduPCS-Go',b'download'] and os.fsencode(q) in args:
            return True
    return False

for q, size, md5 in files:
    key = (size,md5)
    p = local(q)
    source = sources.get(key) if md5 else None
    report(stage='download', path=q, completed=count, bytes=total, errors=len(errors), reused=reused, current_size=size)
    if not valid(p,size):
        while in_flight(q):
            report(current_bytes=p.stat().st_size if p.exists() else 0)
            time.sleep(15)
    for attempt in range(3):
        if download(q,size,source):
            count += 1
            total += size
            if source:
                reused += 1
            sources[key] = p
            break
        if attempt < 2:
            time.sleep(30*(attempt+1))
    else:
        errors.append(q)
        (job/'errors.json').write_text(json.dumps(errors))
        if len(errors)>=3:
            raise RuntimeError('download errors')
    status.pop('current_bytes', None)
report(stage='partial' if errors else 'complete',completed=count,bytes=total,errors=len(errors),reused=reused)
sys.exit(int(bool(errors)))
