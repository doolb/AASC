#!/usr/bin/env python3
"""打包手机自带网关。只在构建期准备校验过的依赖，手机运行时不下载或更新组件。"""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess as sp
import tempfile
import urllib.request
import zipfile

base = Path(__file__).resolve().parents[1]
source = base/'tools/PhoneGateway'
out = base/'artifacts/phone-gateway'
cache = out/'cache'
sdk = Path(os.environ.get('ANDROID_HOME', '/opt/android-sdk'))
android = sdk/'platforms/android-34/android.jar'
upstream = base.parent/'virtual-desktop-streamer'
keyboard = upstream/'artifacts/dex-keyboard/VD.DexKeyboard.dex'
scratch = base.parents[1]/'tmp/ai'
maven = 'https://repo.maven.apache.org/maven2/'
github = 'https://raw.githubusercontent.com/'
server_digest = 'deacb991ed2509715160ffdc7907e47b4160eb30d1566217e9047fd5b8850cae'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def install(path, data):
    if path.is_file() and path.read_bytes() == data:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=tmp, delete=False) as part:
        part.write(data)
    shutil.move(part.name, path)


def fetch(file, url, expected, local=None):
    # 已有的二进制和预置缓存同样验证，拒绝损坏的文件，不静默切换到其他版本。
    path = cache/file
    candidates = [path]
    if os.environ.get('VD_PHONE_CACHE'):
        candidates.append(Path(os.environ['VD_PHONE_CACHE'])/file)
    if local:
        candidates.append(Path(local))
    found = next((f for f in candidates if f.is_file()), None)
    if found:
        content = found.read_bytes()
    else:
        with urllib.request.urlopen(url, timeout=45) as response:
            content = response.read(16*1024*1024)
    if digest(content) != expected:
        raise SystemExit(f'{file} 摘要不符，请核对来源及版本')
    install(path, content)
    return path


def build():
    inputs = [upstream/'tools/DexKeyboard/DexKeyboard.java', upstream/'scripts/build-dex-keyboard.sh']
    if not keyboard.exists() or any(p.stat().st_mtime > keyboard.stat().st_mtime for p in inputs):
        sp.run(['npm', 'run', 'build:dex-keyboard'], cwd=upstream, check=True, timeout=240)
    server = fetch('scrcpy-server-v4.1', 'https://github.com/Genymobile/scrcpy/releases/download/v4.1/scrcpy-server-v4.1',
                   server_digest, os.environ.get('VD_SCRCPY_SERVER', '/usr/share/scrcpy/scrcpy-server'))
    install(out/'scrcpy-server', server.read_bytes())
    install(out/keyboard.name, keyboard.read_bytes())
    licenses = [
        ('scrcpy', 'Genymobile/scrcpy/v4.1', '01c12035bf35af37241298dc7ad538eb2a07e5c940437bc6876feeaa9d1951d0'),
        ('adblib', 'tananaev/adblib/master', '61d879598c25f78a9b249d354891f129946ccdda93a338d994fe71a2d0abd486')
    ]
    for name, path, sha in licenses:
        local = '/usr/share/licenses/scrcpy/LICENSE' if name == 'scrcpy' else None
        license_file = fetch(path.replace('/', '-')+'-LICENSE', github+path+'/LICENSE', sha, local)
        install(out/'licenses'/(name+'-LICENSE.txt'), license_file.read_bytes())
    adb = fetch('adblib-1.3.jar', maven+'com/tananaev/adblib/1.3/adblib-1.3.jar',
                '09cc65b6c457e54f796ebd262aa663a94d84ec13b983cf6f8dd84b29a2416c2e')
    jars = [out/'adblib.jar']
    install(jars[0], adb.read_bytes())
    constants = tmp/'BuildDigest.java'
    constants.write_text('package com.aasc.vd.local;\nfinal class BuildDigest {\n'
                         f'    static final String SERVER="{server_digest}";\n'
                         f'    static final String KEYS="{digest(keyboard.read_bytes())}";\n}}\n')
    direct = base/'tools/AdbScreen/Screen.java'
    files = sorted(source.rglob('*.java')) + [constants, direct]
    inputs = [Path(__file__), *files, *jars]
    stamp = digest(''.join(digest(p.read_bytes()) for p in inputs).encode())
    dest = out/'vd-phone-gateway.jar'
    marker = out/'source.sha256'
    standalone = out/'vd-adb-screen.jar'
    if dest.exists() and standalone.exists() and marker.exists() and marker.read_text() == (
            stamp+':'+digest(dest.read_bytes())+':'+digest(standalone.read_bytes())):
        return
    env = dict(os.environ, TMPDIR=str(tmp), JAVA_TOOL_OPTIONS=f'-Xmx384m -XX:ActiveProcessorCount=2 -Djava.io.tmpdir={tmp}')
    classes = tmp/'classes'
    classes.mkdir()
    sp.run(['javac', '--release', '8', '-encoding', 'UTF-8', '-g:none', '-d', classes,
            '-cp', os.pathsep.join(map(str, [android, *jars])), *files], env=env, check=True, timeout=180)
    with zipfile.ZipFile(tmp/'gateway.jar', 'w') as archive:
        for file in sorted(classes.rglob('*.class')):
            if file.name != 'Screen.class':
                archive.writestr(zipfile.ZipInfo(file.relative_to(classes).as_posix()), file.read_bytes())
    # 被控端无需 APK。仅合入固定屏幕入口及其依赖，不打包 Android 令牌、ADB 发起器或任何密钥。
    names={'Screen','Agent','AgentAssets','BuildDigest','Child','MediaLane'}
    selected=[p for p in sorted(classes.rglob('*.class')) if p.stem.split('$')[0] in names]
    dex = tmp/'direct'
    dex.mkdir()
    sp.run([sdk/'build-tools/36.0.0/d8','--release','--min-api','28','--lib',android,
            '--output',dex,*selected],env=env,check=True,timeout=150)
    with zipfile.ZipFile(tmp/'screen.jar','w') as archive:
        for name,file in [('classes.dex',dex/'classes.dex'),('assets/gateway/scrcpy-server',server),
                          ('assets/gateway/VD.DexKeyboard.dex',keyboard)]:
            archive.writestr(zipfile.ZipInfo(name),file.read_bytes(),compress_type=zipfile.ZIP_DEFLATED)
    install(standalone,(tmp/'screen.jar').read_bytes())
    install(dest, (tmp/'gateway.jar').read_bytes())
    install(marker, (stamp+':'+digest(dest.read_bytes())+':'+digest(standalone.read_bytes())).encode())


if __name__ == '__main__':
    scratch.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='vd-gateway-', dir=scratch) as directory:
        tmp = Path(directory)
        build()
        print('手机网关与依赖已核对，scrcpy 4.1')
