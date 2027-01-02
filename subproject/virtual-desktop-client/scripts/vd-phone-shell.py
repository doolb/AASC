#!/usr/bin/env python3
"""机主手动开启的手机内屏共享。新版 APK 自带已校验的 scrcpy-server，可多次断开重连。"""
from pathlib import Path
import argparse,hashlib,re,secrets,signal,struct,subprocess as sp,sys

here=Path(__file__).resolve().parent
package='com.aasc.virtualdesktopclient'
# 该开发环境中已和原版 4.1 联验的 server。不同分发的构建须手动核对可信 SHA-256。
tested='deacb991ed2509715160ffdc7907e47b4160eb30d1566217e9047fd5b8850cae'

def run_source(command,init,ready):
    with sp.Popen(command,stdin=sp.PIPE) as child:
        try:
            child.stdin.write(init)
            child.stdin.flush()
            if ready:ready(child)
            if child.wait()!=0:raise RuntimeError('本次共享已结束、被拒绝或编码器不可用')
        finally:
            if child.poll() is None:
                # 优先关闭标准输入，让手机侧释放编码器后退出。ADB 传输中断时再回收本机进程。
                try:child.stdin.close()
                except OSError:pass
                try:child.wait(12)
                except sp.TimeoutExpired:
                    child.terminate()
                    try:child.wait(5)
                    except sp.TimeoutExpired:child.kill()

def start(serial,code,helper,server,app,ready=None):
    if not re.fullmatch(r'[a-zA-Z0-9._:\[\]-]{1,160}',serial) or not re.fullmatch('[a-f0-9]{10}',code):
        raise ValueError('请指定授权设备以及手机当前显示的十位共享码')
    if app not in (package,package+'.validation') or not helper.is_file() or not server.is_file():
        raise ValueError('缺少手机组件或本机采集源')
    prefix=['adb','-s',serial]
    def adb(*args):
        return sp.check_output([*prefix,*args],timeout=45,text=True).strip()
    if adb('get-state')!='device':raise ValueError('该手机尚未授权')
    apps=adb('shell','pm','list','packages','-U',app)
    uid=re.search(r'^package:'+re.escape(app)+r'\s+uid:(\d+)\s*$',apps,re.M)
    if uid is None or int(uid[1])<10000:raise ValueError('手机未安装指定版本的 VD')
    # 日常版 v14 起可以直接使用应用内置的受限助手。其余版本和旧版回显夹具保留 VD3 流程。
    if app==package and ready is None:
        info=adb('shell','dumpsys','package',app)
        version=re.search(r'^\s*versionCode=(\d+)\b',info,re.M)
        if version and int(version[1])>=14:
            paths=adb('shell','pm','path',app)
            apk=re.fullmatch(r'package:((?:/data|/mnt/expand/[A-Za-z0-9-]+)/app/(?:[A-Za-z0-9_~+=-]+/)?'+
                re.escape(app)+r'-[A-Za-z0-9_~+=-]+/base\.apk)',paths.splitlines()[0])
            if not apk:raise ValueError('无法核对已安装 VD 的路径')
            uri='content://'+app+'.source/agent/'+code
            fields=re.fullmatch(r'VD4 ([0-9]{4,5}) ([A-F0-9]{64}) ([A-F0-9]{64})',adb('shell','content','read','--uri',uri))
            if fields is None or not 1024<=int(fields[1])<=65535:
                raise ValueError('请确认手机选择了电脑启动 Shell，且本轮共享码未使用')
            ticket=struct.pack('>H',int(fields[1]))+bytes.fromhex(fields[2]+fields[3])+bytes([1])
            command=[*prefix,'shell','-T','CLASSPATH='+apk[1],'exec','/system/bin/app_process','/','com.aasc.vd.local.Agent']
            print('手机内屏只读共享 · 不限时。请保留本窗口，断开观看后可以输入令牌重连。',flush=True)
            run_source(command,ticket,None)
            return
    root='/data/local/tmp/vd-mobile-'+secrets.token_hex(12)
    adb('shell','mkdir','-m','700',root)
    names=[]
    try:
        for source,name in [(helper,'source.dex'),(server,'video.jar')]:
            target=root+'/'+name
            names.append(target)
            adb('push',source,target)
            adb('shell','chmod','400',target)
            if adb('shell','sha256sum',target).split()[0]!=hashlib.sha256(source.read_bytes()).hexdigest():
                raise ValueError('传输后校验失败')
        # 由手机系统核验调用者 UID。仅将本轮握手资料送入标准输入，不放在进程参数或文件中。
        uri='content://'+app+'.source/link/'+code
        data=adb('shell','content','read','--uri',uri)
        fields=re.fullmatch(r'VD3 ([0-9]{4,5}) ([A-F0-9]{64}) ([A-F0-9]{64})',data)
        if fields is None or not 1024<=int(fields[1])<=65535:
            raise ValueError('共享码无效或已用过，请重新在手机端开启授权 Shell 共享')
        init=struct.pack('>H',int(fields[1]))+bytes.fromhex(fields[2]+fields[3])
        command=[*prefix,'shell','-T','CLASSPATH='+':'.join(names),'exec','app_process','/','com.aasc.vd.lan.MobileSource']
        print('等待手机本次共享。请在手机页面或常驻通知中停止。',flush=True)
        run_source(command,init,ready)
    finally:
        # 部分旧版 ART 会在专属目录额外生成 oat 文件。只清理本次两个输入文件派生的固定名称。
        cleanup="""cd {root} && [ ! -L oat ] || exit 1
for f in source.dex video.jar; do if [ -f "$f" ]; then rm "$f" || exit 1; fi; done
for abi in arm arm64 x86 x86_64; do
    d=oat/$abi
    [ -d "$d" ] || continue
    [ ! -L "$d" ] || exit 1
    for stem in source video; do
        for kind in odex vdex art; do
            f=$d/$stem.$kind
            if [ -f "$f" ]; then rm "$f" || exit 1; fi
        done
    done
    rmdir "$d" || exit 1
done
if [ -d oat ]; then rmdir oat || exit 1; fi
cd /data/local/tmp && rmdir {root}
""".format(root=root)
        sp.run([*prefix,'shell',cleanup],timeout=30,check=True)

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('serial',help='adb devices 中已授权的序列号')
    parser.add_argument('code',help='本次十位共享码')
    default=here/'scrcpy-server'
    parser.add_argument('--server',type=Path,default=default if default.is_file() else Path('/usr/share/scrcpy/scrcpy-server'))
    parser.add_argument('--sha256',default=tested,help='经过机主核实的 scrcpy-server 4.1 摘要')
    args=parser.parse_args()
    dex=here/'VD.PhoneShell.dex'
    if not dex.is_file():dex=here.parent/'artifacts/phone-shell/VD.PhoneShell.dex'
    if not args.server.is_file() or hashlib.sha256(args.server.read_bytes()).hexdigest()!=args.sha256.lower():
        raise ValueError('请提供经核实的 scrcpy-server 4.1 文件和 SHA-256')
    start(args.serial,args.code,dex,args.server,package)

if __name__=='__main__':
    def interrupted(*_):raise KeyboardInterrupt()
    for name in ('SIGTERM','SIGHUP'):
        if hasattr(signal,name):signal.signal(getattr(signal,name),interrupted)
    try:main()
    except KeyboardInterrupt:
        print('已请求结束本轮手机共享。',file=sys.stderr)
        raise SystemExit(130)
    except (OSError,RuntimeError,ValueError,sp.SubprocessError) as error:
        print('无法完成本次共享。',error,file=sys.stderr)
        raise SystemExit(1)
