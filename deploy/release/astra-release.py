#!/usr/bin/python3 -I
"""NAS 上的 Astra CLI 发行入口。只处理本仓库的正式 CLI 清单，不签插件。"""
import argparse
import base64
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from urllib.request import urlopen

from cryptography.hazmat.primitives import serialization

ROOT = Path('/var/lib/astra-release')
REPO = 'SakuraChiyo0v0/astra-cli'
GIT = 'git@github.com:' + REPO + '.git'
PREFIX = b'astra-cli-release/v1\n'
FINGERPRINT = '737ae75bf435a3e8c60bb59145b5b5bfbdc39ed3e242e7268bbce09015b367ed'
SHA = re.compile('[0-9a-f]{64}')


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(data):
    return base64.b64encode(data).decode('ascii')


def validate(raw, version, expected):
    require(len(raw) < 16384 and digest(raw) == expected, '清单摘要不匹配')
    doc = json.loads(raw)
    require((json.dumps(doc, separators=(',', ':')) + '\n').encode() == raw, '需要原始构建输出')
    require(set(doc) == {'repository', 'version', 'plugins', 'assets', 'coreTree', 'stubSha256'}
            and doc['repository'] == REPO and doc['version'] == version, '项目或版本错误')
    names = {f'astra-cli-v{version}.tar.gz', f'astra-cli-v{version}-full.tar.gz',
             'SHA256SUMS', 'upgrade.mjs'}
    require(set(doc['assets']) == names, '发行物不全')
    plugins = doc['plugins']
    require(set(plugins) == {'sequence', 'indexSha256'} and type(plugins['sequence']) is int
            and plugins['sequence'] >= 3, '插件清单错误')
    for value in [doc['coreTree'], doc['stubSha256'], plugins['indexSha256'], *doc['assets'].values()]:
        require(SHA.fullmatch(value), '非法文件摘要')
    return doc


def issue(raw):
    pub = json.loads((ROOT / 'public.json').read_bytes())
    der = base64.b64decode(pub['spki'], validate=True)
    require(digest(der) == pub['keyId'] == FINGERPRINT, '签发身份不符')
    key = serialization.load_der_private_key(
        (Path(os.environ['CREDENTIALS_DIRECTORY']) / 'astra-cli').read_bytes(), password=None)
    signature = key.sign(PREFIX + raw)
    serialization.load_der_public_key(der).verify(signature, PREFIX + raw)
    return dict(schemaVersion=1, keyId=FINGERPRINT, signed=encode(raw), signature=encode(signature))


def sign(raw, version, expected, record):
    validate(raw, version, expected)
    if record.exists():
        previous = json.loads(record.read_bytes())
        require(previous['signed'] == encode(raw), '该版本已签过另一清单，必须更换版本')
        return previous
    cmd = ['systemd-run', '-q', '--collect', '--pipe', '--wait']
    for option in ['LoadCredentialEncrypted=astra-cli:' + str(ROOT / 'issuer.cred'),
                   'PrivateNetwork=yes', 'ProtectSystem=strict', 'PrivateTmp=yes',
                   'NoNewPrivileges=yes', 'ProtectHome=yes', 'LimitCORE=0']:
        cmd += ['-p', option]
    cmd += ['/usr/bin/python3', '-I', str(Path(__file__).resolve()), '_issue', version, expected]
    result = json.loads(subprocess.check_output(cmd, input=raw, timeout=45))
    require(result['keyId'] == FINGERPRINT and result['signed'] == encode(raw), '回读不符')
    tmp = record.with_suffix('.tmp')
    tmp.write_text(json.dumps(result, indent=2) + '\n')
    tmp.replace(record)
    return result


def github(path):
    with urlopen('https://api.github.com/repos/' + REPO + '/' + path, timeout=25) as r:
        return json.load(r)


def publish(version, sha, record, dry_run):
    require(re.fullmatch('[0-9a-f]{40}', sha), '需要完整主分支提交号')
    tag = 'v' + version
    require(github('branches/master')['commit']['sha'] == sha, '提交与 master 不一致')
    runs = github('actions/workflows/ci.yml/runs?branch=master&event=push&head_sha=' + sha)['workflow_runs']
    require(runs and runs[0]['head_sha'] == sha and runs[0]['conclusion'] == 'success', '主分支 CI 未通过')
    expected = json.loads(record.read_bytes())
    raw = base64.b64decode(expected['signed'], validate=True)
    doc = validate(raw, version, digest(raw))
    public = base64.b64decode(json.loads((ROOT / 'public.json').read_bytes())['spki'])
    require(digest(public) == expected['keyId'] == FINGERPRINT, '公钥不符')
    serialization.load_der_public_key(public).verify(base64.b64decode(expected['signature']), PREFIX + raw)
    # 隔离临时裸仓，不接触任何现有工作树。只有固定标签可推送。
    script = r"""
set -eu
umask 077
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
git init -q --bare
git fetch --quiet --depth 1 --no-tags "$1" refs/heads/master
test "$(git rev-parse FETCH_HEAD)" = "$2"
check() {
  test "$(git show "$2:$1" | sha256sum | cut -d' ' -f1)" = "$3"
}
check release/cli-payload.json "$2" "$4"
check release/release-signature.json "$2" "$5"
check deploy/upgrade.mjs "$2" "$6"
test -z "$(git ls-remote "$1" "refs/tags/$3")"
if [ "$7" = dry ]; then
  git push --dry-run "$1" "$2:refs/tags/$3"
else
  git push "$1" "$2:refs/tags/$3"
  test "$(git ls-remote "$1" "refs/tags/$3" | cut -f1)" = "$2"
fi
"""
    subprocess.run(['/usr/bin/docker', 'exec', '-u', 'hermes', 'hermes', 'sh', '-c', script,
                    'astra-release', GIT, sha, tag, digest(raw), digest(record.read_bytes()),
                    doc['assets']['upgrade.mjs'], 'dry' if dry_run else 'publish'], check=True, timeout=180)
    return dict(tag=tag, commit=sha, dryRun=dry_run, ci=runs[0]['id'])


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['sign', 'preflight', 'publish', '_issue'])
    parser.add_argument('version')
    parser.add_argument('digest')
    a = parser.parse_args()
    require(os.geteuid() == 0, '仅限 NAS 管理员')
    require(re.fullmatch(r'2\.(?:[89]|[1-9][0-9]+)\.(?:0|[1-9][0-9]*)', a.version), '不支持此版本')
    if a.action in ('_issue', 'sign'):
        raw = sys.stdin.buffer.read(16384)
        validate(raw, a.version, a.digest)
        if a.action == '_issue':
            print(json.dumps(issue(raw)))
            return
    with (ROOT / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        record = ROOT / (a.version + '.json')
        if a.action == 'sign':
            result = sign(raw, a.version, a.digest, record)
        else:
            result = publish(a.version, a.digest, record, a.action == 'preflight')
        with (ROOT / 'history.jsonl').open('a') as log:
            print(json.dumps(dict(time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                                  action=a.action, version=a.version, digest=a.digest)), file=log)
        print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
