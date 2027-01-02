#!/usr/bin/env python3
"""仅限明确获准安装专用页、采集测试色块和验证鼠标键盘的 Note 8。使用已授权的 adb 命令行。"""
import os,re,runpy,signal,subprocess as sp,sys,tempfile
from contextlib import ExitStack
from pathlib import Path
sys.dont_write_bytecode=True
from native_gateway_test import base,client_dll

def verify(serial):
    if not re.fullmatch(r'(?:[0-9]{1,3}\.){3}[0-9]{1,3}:[0-9]{1,5}',serial):raise ValueError('请指定手机地址和端口')
    def adb(*args,timeout=40):
        return sp.check_output(['adb','-s',serial,*args],text=True,timeout=timeout).strip()
    if adb('shell','getprop','ro.product.model')!='SM-N9500':raise ValueError('限已获授权的 Note 8')
    if not re.search(r'mDesktopDisplayId=2\b',adb('shell',"dumpsys desktopmode | grep 'mDesktopDisplayId='")):
        raise RuntimeError('当前 DeX 不在显示器 2')
    if adb('shell','pm','list','packages','com.aasc.virtualdesktopclient.validation'):
        raise RuntimeError('请先结束其他专用页验收')
    with tempfile.TemporaryDirectory(dir=base.parents[1]/'tmp/ai',prefix='vd-dex-screen-') as work,ExitStack() as clean:
        apk=runpy.run_path(base/'scripts/test-native-input-probe.py')['build'](work)
        state=runpy.run_path(base/'scripts/test-native-android.py')['gateway_page'](adb,apk,clean)
        env=dict(os.environ,VD_DEDICATED_DEX_PAGE='1',TMPDIR=work)
        ready=False
        with sp.Popen(['dotnet',client_dll,'adb-inspect',serial,'dedicated-dex'],env=env,stdin=sp.PIPE,stdout=sp.PIPE,text=True) as child:
            try:
                for line in child.stdout:
                    if line.startswith('probe '):
                        child.stdin.write(state(line.strip().split()[1]).decode('ascii'))
                        child.stdin.flush()
                    else:
                        print(line.strip(),flush=True)
                        ready|=line.startswith('PASS real DeX dedicated')
                if child.wait(10)!=0 or not ready:raise RuntimeError('专用页验收未通过')
            finally:
                # 焦点、页面或回执变化时先中止后续输入，由客户端回收组件再卸载测试页。
                child.stdin.close()
                try:child.wait(18)
                except sp.TimeoutExpired:child.terminate()

if __name__=='__main__':
    def interrupt(*_):raise InterruptedError()
    signal.signal(signal.SIGTERM,interrupt)
    if len(sys.argv)!=3 or sys.argv[1]!='--dedicated-page':raise SystemExit('仅限机主授权的 --dedicated-page 手机IP:端口')
    verify(sys.argv[2])
