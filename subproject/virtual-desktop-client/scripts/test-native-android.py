#!/usr/bin/env python3
"""机主授权的独立专用页，仅与回环夹具交互。真机仅使用进程内合成文本，不访问系统剪贴板。"""
import base64,os,re,runpy,secrets,select,signal,socket,subprocess as sp,sys,tempfile,time,threading
from pathlib import Path
from contextlib import ExitStack,contextmanager
sys.dont_write_bytecode=True
from native_gateway_test import base
from native_vnc_fixture import fixture
from native_rdp_fixture import server,bridge,certificate,build_nla

package='com.aasc.virtualdesktopclient.validation'
apk=base/('android/bin/Debug/net10.0-android36.0/'+package+'-Signed.apk')

@contextmanager
def route(phone,service):
    done=threading.Event()
    with phone,socket.create_connection(('127.0.0.1',service),timeout=20) as host:
        def pump():
            try:
                while not done.is_set():
                    for source in select.select([phone,host],[],[],.2)[0]:
                        data=source.recv(32768)
                        if not data:return
                        (host if source==phone else phone).sendall(data)
            except OSError:pass
            finally:
                try:phone.shutdown(socket.SHUT_WR)
                except OSError:pass
        worker=threading.Thread(target=pump,daemon=True)
        worker.start()
        try:yield
        finally:done.set();worker.join(2)

def sample(size):
    return base64.b64encode(sp.check_output(['ffmpeg','-loglevel','error','-nostdin','-f','lavfi',
        '-i','testsrc2=size='+size+':rate=1','-frames:v','1','-c:v','libx264','-threads','1',
        '-preset','ultrafast','-tune','zerolatency','-f','h264','pipe:1']))

def gateway_page(adb,apk_path,cleanup):
    """无网络权限的独立 DeX 色块页。只有机主核对授权后才显示，绝不操作系统调试窗口。"""
    test='com.aasc.vd.inputcheck'
    sdk=Path(os.environ.get('ANDROID_HOME','/opt/android-sdk'))
    badging=sp.check_output([sdk/'build-tools/36.0.0/aapt','dump','badging',apk_path],text=True)
    if "package: name='"+test+"'" not in badging or 'application-debuggable' not in badging or 'uses-permission:' in badging:
        raise RuntimeError('错误的测试页')
    if adb('shell','pm','list','packages',test):raise RuntimeError('同名 DeX 测试页已经存在，未覆盖')
    if 'Success' not in adb('install',apk_path,timeout=75):raise RuntimeError('DeX 测试页安装失败')
    def remove():
        if 'Success' not in adb('uninstall',test):raise RuntimeError('独立 DeX 测试页卸载失败')
        print('PASS removed dedicated DeX page',flush=True)
    cleanup.callback(remove)
    steps=iter(['page','focus','before-tap','tapped','before-key','typed'])
    def state(step):
        if step!=next(steps):raise RuntimeError('验收步骤错误')
        if step=='page':
            result=adb('shell','am','start','-W','--display','2','--ez','samsung','true','--ez','gateway','true','-n',test+'/.Probe')
            if 'Error' in result:raise RuntimeError('DeX 专用测试页启动失败')
            time.sleep(.8)
        expected={'tapped':(1,0),'before-key':(1,0),'typed':(1,1)}.get(step,(0,0))
        deadline=time.monotonic()+7
        while True:
            raw=adb('shell',f'run-as {test} cat files/state-2 2>/dev/null || true')
            if re.fullmatch(r'[0-9]+( [0-9]+){9}',raw):
                display,active,tap,key,hover,x,y,width,height,keyboard=map(int,raw.split())
                if display!=2 or active!=1 or keyboard!=0:raise RuntimeError('DeX 测试页失去焦点')
                if (tap,key)==expected and 50<=x<=width-50 and 50<=y<=height-50:
                    focus=adb('shell',"dumpsys window windows | grep '^  mCurrentFocus=Window' | grep -c 'com.aasc.vd.inputcheck/' || true")
                    if focus!='1':raise RuntimeError('DeX 专用测试页不在前台')
                    return f'{x} {y} {width} {height}\n'.encode('ascii')
            if time.monotonic()>deadline:raise RuntimeError('未收到专用测试页回执 '+step)
            time.sleep(.12)
    return state

def verify(serial,display,cases,*,probe_apk=None):
    if not re.fullmatch(r'\d+',display):raise ValueError('请显式输入已获准的显示器编号')
    def adb(*args,stdin=None,timeout=40):
        return sp.check_output(['adb','-s',serial,*args],input=stdin,timeout=timeout,text=True).strip()
    if 'gateway' in cases and (cases!=['gateway'] or display!='0' or adb('shell','getprop','ro.product.model')!='SM-N9500'):
        raise ValueError('本机控制验收仅用于获准的 Note 8 内屏 0 授权页和 DeX 2 专用测试页')
    if adb('shell','pm','list','packages',package):raise RuntimeError('同名验证包已经存在，未覆盖')
    sdk=Path(os.environ.get('ANDROID_HOME','/opt/android-sdk'))
    badging=sp.check_output([sdk/'build-tools/36.0.0/aapt','dump','badging',apk],text=True)
    assert "package: name='"+package+"'" in badging and 'application-debuggable' in badging
    activity=re.search("launchable-activity: name='([^']+)'",badging)[1]
    with tempfile.TemporaryDirectory(prefix='vd-android-desktop-',dir=base.parents[1]/'tmp/ai') as work, ExitStack() as clean:
        d=Path(work)
        env=dict(os.environ,HOME=work,TMPDIR=work,XDG_CONFIG_HOME=work,XDG_CACHE_HOME=work,XDG_DATA_HOME=work,
            KRB5_CONFIG=str(d/'krb5.conf'),KRB5CCNAME='MEMORY:vd-local-test')
        (d/'krb5.conf').write_text('[libdefaults]\n default_realm = VD.INVALID\n dns_lookup_kdc = false\n dns_lookup_realm = false\n')
        if 'gateway' in cases:
            # DeX 可能复用上次已过期的系统对话框，导致机主同意后系统却收到旧指纹。
            for query in ('window windows','activity activities'):
                if adb('shell',f"dumpsys {query} | grep -icE 'UsbDebuggingActivity|AdbDebuggingActivity' || true")!='0':
                    raise RuntimeError('存在旧调试确认窗口，请由机主关闭后再开始')
            if not re.search(r'mDesktopDisplayId=2\b',adb('shell',"dumpsys desktopmode | grep 'mDesktopDisplayId='")):
                raise RuntimeError('当前 DeX 不在显示器 2')
            if probe_apk is None:
                work_probe=d/'probe'
                work_probe.mkdir()
                probe_apk=runpy.run_path(base/'scripts/test-native-input-probe.py')['build'](str(work_probe))
            state=gateway_page(adb,probe_apk,clean)
        if 'vnc' in cases:vncport,secret=fixture(clean,d,env)
        if 'rdp' in cases or 'nla' in cases:
            pin=certificate(d,env)
            source=os.environ.get('VD_TEST_FREERDP_SOURCE')
            nla=build_nla(source,d) if 'nla' in cases and source else None
            if 'nla' in cases and not nla:raise ValueError('需要 VD_TEST_FREERDP_SOURCE')
        if 'wpf' in cases and not Path(os.environ.get('VD_TEST_WPF_EXE','')).is_file():
            raise RuntimeError('真机窗口验收需要 VD_TEST_WPF_EXE')
        if 'cross' in cases or 'wpf' in cases:
            # 等待解码器冷启动完成再让手机开流，不延长生产首帧时限。
            sp.run(['ffmpeg','-version'],check=True,timeout=60,stdout=sp.DEVNULL)
        if 'video' in cases:a,b=sample('384x216'),sample('444x216')
        if 'shell' in cases:
            # 只构建没有采集逻辑的回显桩。本测试不能从参数替换成本机 scrcpy-server。
            helper=base/'artifacts/phone-shell/VD.PhoneShell.dex'
            assert helper.is_file(),'需要 npm run build:phone-shell'
            dummy=d/'synthetic.dex'
            runpy.run_path(base/'scripts/build-phone-shell.py')['compile_dex'](base/'tests/NativeDesktopSmoke/phone/Server.java',dummy)
            launcher=runpy.run_path(base/'scripts/vd-phone-shell.py')['start']
        nonce=secrets.token_hex(16)
        if 'Success' not in adb('install',apk,timeout=150):raise RuntimeError('验证包安装失败')
        try:
            adb('shell','run-as',package,'mkdir','-p','files')
            adb('shell',f"run-as {package} sh -c 'cat > files/vd-native-probe'",stdin=nonce+'\n')
            result=adb('shell','am','start','--display',display,'-n',package+'/'+activity)
            if 'Error' in result:raise RuntimeError('专用验收页无法启动')
            print('Started dedicated Android test page',flush=True)
            for _ in range(70):
                device_port=adb('shell',f'run-as {package} cat files/vd-native-probe-port 2>/dev/null || true')
                if device_port.isdecimal():break
                time.sleep(.4)
            else:raise RuntimeError('专用页未准备就绪')
            remote='tcp:'+device_port
            local=adb('forward','tcp:0',remote)
            if not local.isdecimal():raise RuntimeError('专用通道创建失败')
            def remove():
                if any(row.split()==[serial,'tcp:'+local,remote] for row in adb('forward','--list').splitlines()):
                    adb('forward','--remove','tcp:'+local)
            clean.callback(remove)
            def connect():
                link=socket.create_connection(('127.0.0.1',int(local)),timeout=75)
                link.sendall(nonce.encode())
                return link
            channel=clean.enter_context(connect())
            reader=clean.enter_context(channel.makefile('rb'))
            def receive():return reader.readline(256).strip().decode('ascii')
            if receive()!='ready':raise RuntimeError('独立验收页握手失败')
            for case in cases:
                if case=='vnc':
                    channel.sendall(f'vnc {secret} -\n'.encode())
                    with route(connect(),vncport):
                        reply=receive()
                        expected='vnc clipboard'
                        if reply!=expected:raise RuntimeError('未进入指定的中文剪贴板测试 '+reply)
                        deadline=time.monotonic()+8
                        while True:
                            sample_text=sp.run(['xclip','-selection','clipboard','-o'],env=env,timeout=5,capture_output=True)
                            if sample_text.returncode==0 and sample_text.stdout=='中文🌏𠮷\n发往电脑\t  '.encode():break
                            if time.monotonic()>=deadline:raise RuntimeError('电脑端未收到完整的 UTF-8')
                            time.sleep(.15)
                        owner=sp.Popen(['xclip','-selection','clipboard','-quiet','-i'],
                            env=env,stdin=sp.PIPE,stdout=sp.DEVNULL,stderr=sp.DEVNULL)
                        try:
                            owner.stdin.write('繁體🌏𠮷\n发往手机\t  '.encode());owner.stdin.close()
                            time.sleep(.5)
                            channel.sendall(b'vnc updated\n')
                            reply=receive()
                            if reply=='vnc 640x480 ok':print('PASS Android VNC UTF-8 in both directions')
                        finally:
                            owner.terminate();owner.wait(4)
                    assert reply=='vnc 640x480 ok' and (d/'click').exists() and (d/'key').exists() and (d/'ime').exists(),reply
                if case in ('rdp','nla'):
                    with server(d,env,nla if case=='nla' else None) as path,bridge(path) as tcp:
                        login='vd-synthetic-sample' if case=='nla' else secrets.token_hex(6)
                        channel.sendall(f'rdp {login} {pin}\n'.encode())
                        with route(connect(),tcp):reply=receive()
                        logs=(d/'log').read_text(errors='replace')
                        assert reply=='rdp 800x600 ok' and 'pos:45,55' in logs and 'code:0x001E' in logs,reply
                if case=='gateway':
                    channel.settimeout(265)
                    channel.sendall(b'gateway\n')
                    while True:
                        reply=receive()
                        if reply=='gateway ok':break
                        if not reply.startswith('gateway '):raise RuntimeError('本机网关验收中止 '+reply)
                        if reply.startswith('gateway request '):
                            channel.sendall(state(reply.split()[-1]))
                        else:print(reply,flush=True)
                if case=='encoder':
                    channel.sendall(b'encoder\n')
                    reply=receive()
                    assert reply=='encoder ok',reply
                if case=='shell':
                    code=secrets.token_hex(5)
                    results=[]
                    channel.sendall(('shell '+code+'\n').encode('ascii'))
                    ready=receive()
                    assert ready=='shell ready',ready
                    def rejected(value):
                        uri='content://'+package+'.source/link/'+value
                        check=sp.run(['adb','-s',serial,'shell','content','read','--uri',uri],capture_output=True,timeout=10)
                        if b'VD3 ' in check.stdout:raise RuntimeError('错误或已经兑换的标识不应交付共享凭据')
                    rejected(('0' if code[0]!='0' else '1')+code[1:])
                    def synthetic(child):
                        rejected(code)
                        results.append(receive())
                        assert results==['shell ok'],results
                        print('PASS Android shell wrong and repeated identifiers rejected',flush=True)
                    launcher(serial,code,helper,dummy,package,synthetic)
                    reply=results[0]
                if case in ('cross','wpf'):
                    import native_phone_cross
                    native_phone_cross.run(adb,serial,channel,receive,window=case=='wpf')
                    reply='cross ok'
                if case=='mobile':
                    channel.sendall(b'mobile\n')
                    reply=receive()
                    assert reply=='mobile tls ok',reply
                if case=='video':
                    channel.sendall(b'video '+a+b' '+b+b'\n')
                    reply=receive()
                    assert reply=='video dual ok',reply
                print('PASS Android',case,reply,flush=True)
            channel.sendall(b'done\n')
            assert receive()=='done'
        finally:
            if 'Success' not in adb('uninstall',package):raise RuntimeError('独立验收包卸载失败')
            print('PASS removed Android validation app',flush=True)

if __name__=='__main__':
    def terminate(_,frame):raise InterruptedError()
    signal.signal(signal.SIGTERM,terminate)
    if len(sys.argv)<4 or sys.argv[1]!='--dedicated-page':
        raise SystemExit('需要 --dedicated-page 授权的ADB序列号 显示器编号 [vnc rdp nla video mobile cross wpf encoder shell | gateway]')
    cases=sys.argv[4:] or ['vnc','rdp','video']
    if not set(cases)<={'vnc','rdp','nla','video','mobile','cross','wpf','encoder','shell','gateway'} or len(cases)>8:raise SystemExit('未知测试项目')
    verify(sys.argv[2],sys.argv[3],cases)
