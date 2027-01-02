#!/usr/bin/env python3
"""通过独立 Wine 和两块隔离 Xvnc 验证 WPF 原生设备窗口，绝不访问当前显示和系统剪贴板。"""
import os,secrets,select,shutil,signal,socket,subprocess as sp,sys,tempfile,time
from contextlib import ExitStack
from pathlib import Path
sys.dont_write_bytecode=True
from native_gateway_test import base,identity,client_dll
from native_vnc_fixture import desktop,fixture,proc
from native_rdp_fixture import server,bridge,certificate,build_nla

def handshake(d,env,window,stack):
    def wait(name,timeout=100):
        end=time.monotonic()+timeout
        while window.poll() is None and time.monotonic()<end:
            if (d/name).exists():return
            time.sleep(.2)
        raise RuntimeError('窗口测试未到达 '+name)
    wait('offered',260)
    end=time.monotonic()+15
    while True:
        data=sp.run(['xclip','-selection','clipboard','-o'],env=env,timeout=8,capture_output=True)
        if data.returncode==0 and data.stdout=='中文🌏𠮷\n发往电脑\t  '.encode():break
        if time.monotonic()>end:raise RuntimeError('WPF 发送未到达')
        time.sleep(.2)
    owner=proc(stack,['xclip','-selection','clipboard','-quiet','-i'],env=env,stdin=sp.PIPE,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
    owner.stdin.write('繁體🌏𠮷\n发往窗口\t  '.encode());owner.stdin.close()
    time.sleep(.6)
    (d/'changed').touch()

def test(exe,cases):
    if not exe.is_file():raise FileNotFoundError(exe)
    with tempfile.TemporaryDirectory(prefix='vd-window-',dir=base.parents[1]/'tmp/ai') as path,ExitStack() as clean:
        d=Path(path)
        trace=clean.enter_context((d/'trace').open('wb'))
        _,env,*_=desktop(d,clean,trace)
        env.update(VD_ISOLATED_DESKTOP_TEST='1',VD_WINDOWS_TEST_FONT='WenQuanYi Micro Hei',
            WINEPREFIX=str(d/'wine'),WINEARCH='win64',WINEDEBUG='-all',WINPR_NATIVE_SSPI='0',
            WINEDLLOVERRIDES='winemenubuilder.exe=d;mshtml=;winedbg.exe=d',
            KRB5_CONFIG=str(d/'krb5.conf'),KRB5CCNAME='MEMORY:vd-local-test')
        (d/'krb5.conf').write_text('[libdefaults]\n default_realm = VD.INVALID\n dns_lookup_kdc = false\n dns_lookup_realm = false\n')
        (d/'permit').write_text(secrets.token_hex(16))
        def wine(*args):
            return sp.run(args,env=env,stdout=trace,stderr=trace,timeout=600,check=True)
        def finish():
            sp.run(['wineserver','-k'],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL,timeout=20)
            sp.run(['wineserver','-w'],env=env,timeout=40)
        clean.callback(finish)
        try:
            # 重复自测可从本项目临时目录内的空白验收前缀复制，绝不复用已登录的用户环境。
            if seed:=os.environ.get('VD_TEST_WINE_SEED'):
                seed=Path(seed).resolve()
                if not seed.is_relative_to((base.parents[1]/'tmp/ai').resolve()) or not (seed/'system.reg').is_file():
                    raise RuntimeError('需要本机临时测试前缀')
                if list((seed/'drive_c/users').glob('*/AppData/Local/AASC/VDClient')):raise RuntimeError('测试前缀不为空')
                wine('cp','-a','--reflink=auto',seed,d/'wine')
            else:
                wine('wineboot','-i')
                wine('wineserver','-w')
            if native:=os.environ.get('VD_TEST_WINE_UCRT'):
                # 只在本轮私有 Wine 目录中使用本机已有的运行时。
                path=d/'wine/drive_c/windows/system32/ucrtbase.dll'
                path.unlink(missing_ok=True)
                shutil.copyfile(native,path)
                env['WINEDLLOVERRIDES']+=';ucrtbase=n,b'
            # Wine 的 CNG 无法生成 ECDSA 设备密钥。只给本轮私有前缀预放三天有效的临时 RSA 身份。
            for mode in cases:
                passphrase=secrets.token_hex(24)
                identity(d,dict(env,VD_TEST_PASSPHRASE=passphrase),'device',days=3)
                (d/'device.pwd').write_text(passphrase)
                with ExitStack() as stack:
                    if mode=='cross':
                        # 只能由真机专用测试脚本在隔离网络中发起。地址固定，目标为本轮专用页回环映射。
                        code=os.environ.get('VD_TEST_PHONE_CODE','')
                        if (os.geteuid()!=0 or [name for i,name in socket.if_nameindex()]!=['lo'] or
                                len(code)!=32 or any(c not in '0123456789abcdef' for c in code)):
                            raise RuntimeError('真机测试需要本轮隔离通道')
                        port=int(os.environ['VD_TEST_PHONE_PORT'])
                        assert 1024<=port<=65535
                        password='  验收🌏 '+code+'  '
                        pin=''
                    elif mode=='phone':
                        # 限制为独立的两个命名空间地址。真实网卡存在时，测试宿主还会主动拒绝运行。
                        if os.environ.get('VD_WINDOW_PHONE_LAB')!='1':raise RuntimeError('需要隔离测试网络')
                        password='  验收🌏 '+secrets.token_hex(12)+'  '
                        lab=proc(stack,['dotnet',client_dll,'phone-lan'],env=dict(env,VD_TEST_PRIVATE_WINDOW=password),
                            stdin=sp.PIPE,stdout=sp.PIPE,stderr=trace,text=True)
                        if not select.select([lab.stdout],[],[],70)[0]:raise RuntimeError('测试网关超时')
                        line=lab.stdout.readline().split()
                        if len(line)!=2 or line[0]!='phone':raise RuntimeError('测试网关启动失败')
                        port=int(line[1]);pin=''
                    elif mode=='vnc':
                        source=dict(env)
                        port,password=fixture(stack,d,source)
                        assert source['DISPLAY']!=env['DISPLAY']
                        pin=''
                    else:
                        pin=certificate(d,env)
                        sample=build_nla(os.environ['VD_TEST_FREERDP_SOURCE'],d) if mode=='nla' else None
                        password='vd-synthetic-sample' if sample else secrets.token_hex(8)
                        target=stack.enter_context(server(d,env,sample))
                        port=stack.enter_context(bridge(target))
                    # Wine 的 Z: 对应文件系统根目录。本轮标记只存在于临时目录。
                    run=dict(env,VD_NATIVE_WINDOW_DIR='Z:'+str(d).replace('/','\\'),
                        VD_NATIVE_WINDOW_PERMIT=(d/'permit').read_text(),VD_NATIVE_WINDOW_KIND=mode,
                        VD_NATIVE_WINDOW_PORT=str(port),VD_NATIVE_WINDOW_PIN=pin,VD_NATIVE_WINDOW_PASSWORD=password)
                    stamp=trace.tell()
                    window=proc(stack,['wine',exe],env=run,stdout=trace,stderr=trace,cwd=exe.parent)
                    if mode=='vnc':handshake(d,source,window,stack)
                    if mode=='vnc' and (dest:=os.environ.get('VD_TEST_WINE_FORM')):
                        target=Path(dest).resolve()
                        if not target.is_relative_to((base.parents[1]/'tmp/ai').resolve()):raise RuntimeError('表单目录无效')
                        with target.open('xb') as output:output.write((d/'native-form.png').read_bytes())
                        with target.with_name(target.stem+'-phone.png').open('xb') as output:
                            output.write((d/'phone-form.png').read_bytes())
                    result=window.wait(270)
                    logs=(d/'trace').read_bytes()[stamp:].decode('utf-8','replace')
                    assert result==0 and 'PASS WPF native '+mode in logs and 'PASS WPF mobile phone token' in logs,result
                    if mode=='cross':
                        clip=d/'fixture.h264'
                        assert clip.is_file() and not clip.is_symlink() and 0<clip.stat().st_size<1048576
                        sample=sp.run(['ffmpeg','-nostdin','-loglevel','error','-xerror','-threads','1',
                            '-f','h264','-i','pipe:0','-frames:v','1','-f','rawvideo','-pix_fmt','yuv420p','-threads','1','pipe:1'],
                            input=clip.read_bytes(),capture_output=True,check=True,timeout=30).stdout
                        pixels=384*216
                        assert len(sample)==pixels*3//2
                        # 手机绘制偏蓝的实心色块，容许编码量化和色域转换差异，不能把花屏或黑帧当成成功。
                        luma=sample[:pixels:97]
                        u=sample[pixels:pixels*5//4:97]
                        v=sample[pixels*5//4::97]
                        assert 75<min(luma)<=max(luma)<165 and max(luma)-min(luma)<12 and min(u)>140 and max(v)<118
                        print('PASS WPF true Android, old token rejected, AVC test pattern 384x216 decoded, login reset',
                            'WPF displayed' if 'PASS WPF native mobile displayed' in logs else 'external decoder',flush=True)
                        continue
                    if mode=='phone':
                        final,_=lab.communicate('done\n',timeout=35)
                        assert lab.returncode==0 and 'PASS phone window authentication' in final
                        print('PASS WPF phone token over private LAN, displays, preview, history',flush=True)
                        continue
                    if mode=='vnc':
                        assert (d/'key').exists() and (d/'click').exists() and (d/'ime').exists() and 'PASS WPF clipboard' in logs
                    else:
                        output=(d/'log').read_text(errors='replace')
                        assert 'pos:45,55' in output and 'code:0x001E' in output
                    print('PASS WPF',mode,'phone token form, pixels, input, history'+(', clipboard' if mode=='vnc' else ''),flush=True)
                    for f in (d/'wine/drive_c/users').glob('*/AppData/Local/AASC/VDClient'):
                        if not f.resolve().is_relative_to(d):raise RuntimeError('测试配置越界')
                        f.rename(d/('state-'+mode))
        except Exception:
            print((d/'trace').read_text(errors='replace')[-3000:],file=sys.stderr)
            raise

if __name__=='__main__':
    def terminate(_,frame):raise InterruptedError()
    signal.signal(signal.SIGTERM,terminate)
    cases=sys.argv[2:] or ['vnc','rdp']
    if cases==['phone'] and os.environ.get('VD_WINDOW_PHONE_LAB')!='1':
        # 不改变宿主路由，网络和临时账户都仅对本轮有效。
        setup="""ip link set lo up
ip address add 192.168.226.10/32 dev lo
ip address add 192.168.226.11/32 dev lo
ip route replace local 192.168.226.10/32 dev lo table local src 192.168.226.11
exec "$@"
"""
        os.execvpe('unshare',['unshare','--user','--map-root-user','--net','--','bash','-ceu',setup,
                    'vd-window',sys.executable,'-B',*sys.argv],dict(os.environ,VD_WINDOW_PHONE_LAB='1'))
    if 'phone' in cases and cases!=['phone']:raise SystemExit('手机窗口验收单独执行')
    if 'cross' in cases and cases!=['cross']:raise SystemExit('真机窗口验收单独执行')
    if not set(cases)<={'vnc','rdp','nla','phone','cross'} or len(cases)!=len(set(cases)):raise SystemExit('测试模式无效')
    test(Path(sys.argv[1]).resolve(),cases)
