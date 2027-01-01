import json, os, re, subprocess, sys, fcntl
from pathlib import Path

NAS_DIR = os.getenv("PANBATCH_DIRECTORY", "/volume1/VRChat")

def execute():
    req = json.loads(sys.stdin.buffer.readline(100000))
    op, args = req["op"], req["args"]
    lengths = {"save":2,"download":1,"files":1,"fetch":2, "resume":1, "status":1, "list":0, "check":0}
    if not isinstance(args,list) or len(args)!=lengths[op]:
        raise ValueError()
    if args and not re.fullmatch(r"[A-Za-z0-9_-]{1,48}",args[0]):
        return {"error":"任务名只能包含英文、数字、下划线和短横线"}
    if op=="check":
        r=subprocess.run(["/opt/data/.local/bin/BaiduPCS-Go","ls","/"],capture_output=True,timeout=25)
        out=(r.stdout+r.stderr).decode(errors="replace")
        return {"data":{"login":r.returncode==0 and "当前目录" in out and "错误" not in out,
                        "destination_ready":os.access("/host-root" + NAS_DIR,os.W_OK)}}
    jobs=Path.home()/"baidu-jobs"
    jobs.mkdir(mode=0o700,exist_ok=True)
    if op=="files":
        failed=req.get("failed",False)
        start=req.get("offset",0)
        if type(start)!=int or start<0:
            return {"error":"offset 无效"}
        job=jobs/args[0]
        if not (job/"job.json").is_file():
            return {"error":"找不到任务"}
        file=job/("errors.json" if failed else "files.json")
        if not file.exists() and not failed:
            return {"error":"文件清单尚未生成"}
        rows=json.loads(file.read_text()) if file.exists() else []
        items=rows[start:start+50]
        if not failed:
            items=[dict(path=q,size=n) for q,n,_ in items]
        return {"data":{"total":len(rows),"items":items,"next":start+50 if start+50<len(rows) else None}}
    text=req.get("text","")
    if op in ("fetch","save"):
        if not re.search(r'https://pan\.baidu\.com/s/1[A-Za-z0-9_-]+',text) or len(text)>16000:
            return {"error":"请通过 stdin 传入百度分享文本"}
        if not re.fullmatch(r'[^./\\\x00-\x1f][^/\\\x00-\x1f]{0,79}',args[1]):
            return {"error":"请提供单层目录名"}
    with open(jobs/".astra.lock","a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if op in ("fetch","save"):
            for file in jobs.glob("*/job.json"):
                current=json.loads(file.read_text())
                if current["url"]==re.search(r'https://pan\.baidu\.com/s/1[A-Za-z0-9_-]+',text).group():
                    return {"error":"同一分享已有任务 "+file.parent.name+"，请先查询状态"}
                if current["folder"]==args[1]:
                    return {"error":"该目录已分配给任务 "+file.parent.name}
        r=subprocess.run(["/opt/data/bin/panbatch",op,*args],env={**os.environ,"PANBATCH_DEDUP":"1" if req.get("dedup") else "0"},input=text,
                         capture_output=True,text=True,timeout=25)
        if r.returncode:
            return {"error":"任务不存在、目录已存在或参数不正确，请用 baidu list 核对"}
        rows=[json.loads(line) for line in r.stdout.splitlines()]
        return {"data":rows if op=="list" else rows[0]}

try:
    result=execute()
except Exception:
    result={"error":"Hermes 未能完成请求，请检查任务状态"}
print(json.dumps(result),flush=True)
