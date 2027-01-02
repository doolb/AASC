"""隔离的测试显示和具有确定背景、键鼠回执的合成桌面。"""
import os,secrets,subprocess as sp,sys,time
from pathlib import Path

def proc(stack,args,**kw):
    p=sp.Popen(args,**kw)
    def stop():
        if p.poll() is not None:return
        p.terminate()
        try:p.wait(5)
        except sp.TimeoutExpired:p.kill();p.wait()
    stack.callback(stop)
    return p

def cpu(p):
    if p.poll()!=None:raise RuntimeError('测试进程中断 '+Path(p.args[0]).name)
    fields=Path(f'/proc/{p.pid}/stat').read_text().rsplit(')',1)[1].split()
    return (int(fields[11])+int(fields[12]))/os.sysconf('SC_CLK_TCK')

def desktop(d,stack,out,*,office=False):
    env={k:v for k,v in os.environ.items() if not k.startswith(('VD_TEST_','VD_NATIVE_'))}
    for k in ('WAYLAND_DISPLAY','DBUS_SESSION_BUS_ADDRESS','SESSION_MANAGER','XAUTHLOCALHOSTNAME'):env.pop(k,None)
    index=next(i for i in range(161,224) if not Path(f'/tmp/.X11-unix/X{i}').exists() and not Path(f'/tmp/.X{i}-lock').exists())
    display=':'+str(index)
    auth=d/f'auth-{index}'
    auth.touch(mode=0o600)
    env.update(DISPLAY=display,XAUTHORITY=str(auth),HOME=str(d),TMPDIR=str(d),XDG_CONFIG_HOME=str(d),XDG_CACHE_HOME=str(d),
               XDG_DATA_HOME=str(d),LC_ALL='C.UTF-8',LP_NUM_THREADS='1')
    sp.run(['xauth','add',display,'.',secrets.token_hex(16)],env=env,check=True)
    password=secrets.token_hex(4)
    pw=d/f'pw-{index}'
    pw.write_bytes(sp.check_output(['vncpasswd','-f'],input=(password+'\n').encode(),env=env))
    pw.chmod(0o600)
    p=proc(stack,['Xvnc',display,'-localhost','-auth',str(auth),'-SecurityTypes',
            'TLSVnc,VncAuth' if office else 'TLSVnc','-rfbauth',str(pw),
            '-geometry','1920x1080','-depth','24','-FrameRate','60','-nolisten','tcp',
            '-SendCutText=0','-AcceptCutText=0','-SendPrimary=0','-SetPrimary=0'],env=env,stdout=out,stderr=out)
    for _ in range(150):
        cpu(p)
        if not sp.call(['xdpyinfo'],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL):break
        time.sleep(.15)
    else:raise RuntimeError('无法启动隔离 Xvnc')
    return p,env,5900+index,password,pw

def fixture(clean,d,env):
    num=next(i for i in range(159,190) if not Path(f'/tmp/.X11-unix/X{i}').exists() and not Path(f'/tmp/.X{i}-lock').exists())
    env.update(DISPLAY=f':{num}',XAUTHORITY=str(d/'auth'))
    for key in ('WAYLAND_DISPLAY','DBUS_SESSION_BUS_ADDRESS','SESSION_MANAGER'):env.pop(key,None)
    (d/'auth').touch(mode=0o600)
    sp.run(['xauth','add',env['DISPLAY'],'.',secrets.token_hex(16)],env=env,check=True)
    secret=secrets.token_hex(4)
    (d/'pw').write_bytes(sp.check_output(['vncpasswd','-f'],input=secret.encode()+b'\n',env=env))
    def spawn(*args):
        p=sp.Popen(args,stdout=sp.DEVNULL,stderr=sp.DEVNULL,cwd=d,env=env)
        def stop():
            if p.poll() is None:
                p.terminate()
                try:p.wait(4)
                except sp.TimeoutExpired:p.kill();p.wait()
        clean.callback(stop)
        return p
    xvnc=spawn('Xvnc',env['DISPLAY'],'-localhost','-auth',env['XAUTHORITY'],'-rfbauth',str(d/'pw'),
        '-geometry','640x480','-nolisten','tcp','-SendPrimary=0','-SetPrimary=0','-SecurityTypes','TLSVnc')
    for _ in range(220):
        if xvnc.poll() is not None:raise RuntimeError('Xvnc 启动失败')
        if sp.run(['xdpyinfo'],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode==0:break
        time.sleep(.1)
    else:raise TimeoutError('Xvnc')
    # Qt 的普通输入框同时检查键盘、中文候选提交与补充平面字符。剪贴板只在独立 Xvnc 内流转。
    env.update(QT_QPA_PLATFORM='xcb',QT_IM_MODULE='xim',XMODIFIERS='@im=none')
    ui=spawn(sys.executable,'-c',"""
from pathlib import Path
from PyQt6.QtWidgets import QApplication,QLineEdit
from PyQt6.QtCore import QTimer,Qt
class Probe(QLineEdit):
    def mousePressEvent(self,event):
        if (event.position().x(),event.position().y())==(45,55):Path('click').touch()
        super().mousePressEvent(event)
def changed(value):
    if value=='a':Path('key').touch()
    if value=='a中文𠮷':Path('ime').touch()
    else:Path('ime').unlink(missing_ok=True)
app=QApplication([])
r=Probe()
r.setWindowFlag(Qt.WindowType.FramelessWindowHint)
r.setStyleSheet('background:#355a86; border:0;')
r.setGeometry(0,0,640,480)
r.textChanged.connect(changed)
r.show()
r.activateWindow()
r.setFocus()
QTimer.singleShot(300,lambda:Path('ready').touch() if r.hasFocus() else None)
app.exec()
""")
    for _ in range(150):
        if (d/'ready').exists():return 5900+num,secret
        if ui.poll() is not None:break
        time.sleep(.1)
    raise TimeoutError('临时 VNC 测试页')
