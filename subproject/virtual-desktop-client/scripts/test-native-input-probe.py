#!/usr/bin/env python3
"""仅在机主允许安装临时测试页和实机输入时显式运行。不会安装或覆盖正式客户端。"""
import os, re, secrets, shutil, signal, subprocess as sp, sys, tempfile, time, hashlib, zipfile
from pathlib import Path
sys.dont_write_bytecode=True
from native_gateway_test import base,gateway,run

package='com.aasc.vd.inputcheck'
sdk=Path(os.environ.get('ANDROID_HOME','/opt/android-sdk'))
tools=sdk/'build-tools/36.0.0'
jar=sdk/'platforms/android-34/android.jar'
src=base/'tests/NativeDesktopSmoke/phone'

def build(work):
    d=Path(work)
    (d/'classes').mkdir()
    env=dict(os.environ,VD_KEY=secrets.token_hex(18),TMPDIR=work,
        JAVA_TOOL_OPTIONS='-Djava.io.tmpdir='+work+' -XX:ActiveProcessorCount=2 -Xmx512m')
    def execute(command):
        sp.run(command,env=env,cwd=d,check=True,timeout=120)
    execute(['javac','--release','8','-cp',jar,'-d',d/'classes',src/'Probe.java'])
    execute([tools/'d8','--min-api','28','--lib',jar,'--output',d,*list((d/'classes').rglob('*.class'))])
    execute([tools/'aapt','package','-f','-M',src/'AndroidManifest.xml','-I',jar,'-F',d/'raw.apk'])
    with zipfile.ZipFile(d/'raw.apk','a',compression=zipfile.ZIP_DEFLATED) as z:z.write(d/'classes.dex','classes.dex')
    execute([tools/'zipalign','-f','4',d/'raw.apk',d/'test.apk'])
    execute(['keytool','-genkeypair','-alias','vdtest','-storepass:env','VD_KEY','-keypass:env','VD_KEY',
        '-dname','CN=VD temporary input probe','-keyalg','RSA','-validity','1','-keystore',d/'probe.p12'])
    execute([tools/'apksigner','sign','--ks',d/'probe.p12','--ks-pass','env:VD_KEY',d/'test.apk'])
    return d/'test.apk'

def verify(serial,modes,apk):
    def adb(*args):
        return sp.check_output(['adb','-s',serial,*args],timeout=25,text=True).strip()
    if adb('shell','pm','list','packages',package):raise RuntimeError('同名测试包已存在，未修改')
    server=Path(os.environ.get('SCRCPY_SERVER_PATH','/usr/share/scrcpy/scrcpy-server'))
    identity=adb('shell','getprop','ro.serialno')
    assert identity and identity!='unknown'
    settings=dict(adb=shutil.which('adb'),server=str(server),serverSha256=hashlib.sha256(server.read_bytes()).hexdigest())
    dex=re.search(r'mDesktopDisplayId=(\d+)',adb('shell',"dumpsys desktopmode | grep 'mDesktopDisplayId='"))
    if not dex or int(dex[1])==0:raise RuntimeError('未发现 DeX 屏幕')
    if 'Success' not in adb('install',apk):raise RuntimeError('验收页安装失败')
    try:
        for mode in modes:
            if mode not in ('sdk','dex','uhid','uhid-keyboard','dex-keys','uhid-dex'):raise ValueError('未知验收模式')
            relative=mode in ('uhid','uhid-keyboard','uhid-dex')
            samsung=mode in ('dex-keys','uhid-dex')
            selected='0' if mode=='sdk' else dex[1]
            adb('shell','am','force-stop',package)
            adb('shell','am','start','-W','--display',selected,'--ez','capture','true' if relative else 'false','--ez','samsung','true' if samsung else 'false','-n',package+'/.Probe')
            time.sleep(1)
            # 在启动视频之前先核对测试页已经位于指定屏幕。窗口不匹配时放弃，不用按键转移焦点。
            result=adb('shell',"dumpsys window windows | grep '^  mCurrentFocus=Window' | grep -c 'com.aasc.vd.inputcheck/' || true")
            if result!='1':raise RuntimeError('测试页不在全局前台')
            state=adb('shell','run-as',package,'cat','files/state-'+selected)
            if not state.startswith(selected+' 1 '):raise RuntimeError('测试页焦点或屏幕不匹配')
            phone=dict(serial=serial,deviceSha256=hashlib.sha256(identity.encode()).hexdigest(),
                screens=['phone','dex'],sdk=mode=='sdk',keyboard=mode=='sdk',mouse=relative,uhidKeyboard=mode=='uhid-keyboard',
                dexMouse=mode in ('dex','dex-keys'),dexKeyboard=samsung,preview=False,audio=False)
            env=dict(os.environ,VD_TEST_PROBE='1',VD_PROBE_DISPLAY=selected,VD_PROBE_SERIAL=serial)
            with gateway(env,'scrcpy',extra=settings,device=phone) as (e,_):
                run('phone-'+mode,e)
                time.sleep(3)
    finally:
        if 'Success' not in adb('uninstall',package):raise RuntimeError('验收页未卸载')
        print('PASS removed dedicated page',flush=True)

if __name__=='__main__':
    if len(sys.argv)<3 or sys.argv[1]!='--dedicated-page':raise SystemExit('需要 --dedicated-page 已授权的ADB序列号 [sdk dex uhid uhid-keyboard dex-keys uhid-dex]')
    def terminate(_,frame):raise InterruptedError()
    signal.signal(signal.SIGTERM,terminate)
    with tempfile.TemporaryDirectory(prefix='vd-input-probe-',dir=base.parents[1]/'tmp/ai') as work:
        verify(sys.argv[2],sys.argv[3:] or ['sdk','dex','uhid'],build(work))
