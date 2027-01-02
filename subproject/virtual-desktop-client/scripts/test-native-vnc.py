#!/usr/bin/env python3
"""独立测试桌面，仅使用临时 Xauthority、一次性密码和合成文本。"""
import contextlib, os, secrets, shutil, subprocess as sp, tempfile, time, threading, queue, sys
from pathlib import Path

base = Path(__file__).resolve().parents[1]
dll = base/'tests/NativeDesktopSmoke/bin/Debug/net10.0/NativeDesktopSmoke.dll'
def run(scenario):
    mode='Auto' if scenario.startswith('Auto') else scenario
    certificate=scenario in ('AutoCertificate','Certificate')
    with tempfile.TemporaryDirectory(prefix='vd-rfb-', dir=base.parents[1]/'tmp/ai') as work, contextlib.ExitStack() as clean:
        d = Path(work)
        num = next(i for i in range(128, 157) if not Path(f'/tmp/.X11-unix/X{i}').exists() and not Path(f'/tmp/.X{i}-lock').exists())
        env = dict(os.environ, HOME=work, TMPDIR=work, DISPLAY=f':{num}', XAUTHORITY=str(d/'auth'),
                   XDG_CONFIG_HOME=work, XDG_CACHE_HOME=work, XDG_DATA_HOME=work, LC_ALL='C.UTF-8')
        for k in ['WAYLAND_DISPLAY','DBUS_SESSION_BUS_ADDRESS','SESSION_MANAGER']:env.pop(k,None)
        (d/'auth').touch(mode=0o600)
        sp.run(['xauth','add',env['DISPLAY'],'.',secrets.token_hex(16)],env=env,check=True)
        password=secrets.token_hex(4)
        (d/'pw').write_bytes(sp.check_output(['vncpasswd','-f'],input=password.encode()+b'\n',env=env))
        def stop(p):
            if p.poll() is None:
                p.terminate()
                try:p.wait(4)
                except sp.TimeoutExpired:p.kill();p.wait()
        def child(args, **opts):
            proc=sp.Popen(args,**opts)
            clean.callback(stop,proc)
            return proc
        log=clean.enter_context((d/'log').open('wb'))
        options=['-SecurityTypes','VncAuth' if scenario=='AutoLoopback' else 'TLSVnc,VncAuth']
        if certificate:
            # 只给合成客户端的单独进程临时信任本次证书。系统 CA 和用户证书库不变。
            sp.run(['openssl','req','-x509','-nodes','-newkey','rsa:2048','-days','1',
                '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout','key.pem','-out','cert.pem'],
                cwd=d,env=env,stdout=log,stderr=log,check=True)
            # 同时提供所有类型，证书无效时也不能回退到另外两类认证。
            options=['-SecurityTypes','X509Vnc,TLSVnc,VncAuth' if scenario=='AutoCertificate' else 'X509Vnc','-X509Cert',str(d/'cert.pem'),'-X509Key',str(d/'key.pem')]
        server=child(['Xvnc',env['DISPLAY'],'-localhost','-auth',env['XAUTHORITY'],'-rfbauth',str(d/'pw'),
                      '-geometry','640x480','-nolisten','tcp','-SendPrimary=0','-SetPrimary=0',*options],
                     env=env, stdout=log, stderr=log)
        for i in range(180):
            if server.poll()!=None:raise RuntimeError('Xvnc failed: '+(d/'log').read_text()[-400:])
            if sp.run(['xdpyinfo'],env=env,stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode==0:break
            time.sleep(.15)
        else:raise TimeoutError('Xvnc')
        ui=child([sys.executable,'-u','-c',"""
import tkinter as tk
r=tk.Tk()
r.geometry('300x300+0+0')
r.overrideredirect(True)
r.configure(background='#abcdef')
r.bind('<KeyPress>',lambda e:print('key',e.keysym))
r.bind('<ButtonPress>',lambda e:print('button',e.x,e.y))
r.update();r.focus_force()
print('ready')
i=0
def change():
 global i
 i+=1
 r.configure(background='#123456' if i%2 else '#abcdef')
 r.after(280,change)
r.after(1000,change)
r.mainloop()
"""],env=env,stdout=sp.PIPE,stderr=log,text=True)
        def lines(p):
            q=queue.Queue()
            def pump():
                for line in p.stdout:q.put(line.strip())
                q.put(None)
            threading.Thread(target=pump,daemon=True).start()
            def wait(prefix,seconds=25):
                until=time.monotonic()+seconds
                record=[]
                while time.monotonic()<until:
                    try:line=q.get(timeout=max(.05,until-time.monotonic()))
                    except queue.Empty:break
                    if line is None:break
                    record.append(line)
                    if line.startswith(prefix):return line
                raise RuntimeError((prefix, record[-12:],(d/'log').read_text()[-320:]))
            return wait
        window=lines(ui)
        window('ready')
        if certificate:
            if os.environ.get('VD_TEST_TUNNEL')!='1':
                for reason,change in [('unknown',{}),('mismatch',dict(SSL_CERT_FILE=str(d/'cert.pem'),VD_TEST_RFB_NAME='other.invalid'))]:
                    test=sp.run(['dotnet',str(dll),'vnc',str(5900+num),mode,'reject'],
                        env=dict(env,VD_TEST_PASSWORD=password,**change),capture_output=True,text=True,timeout=40)
                    assert test.returncode==0 and 'PASS VNC certificate rejected' in test.stdout,(reason,test.stderr[:240])
                    print('PASS X509Vnc rejected',reason,flush=True)
            env['SSL_CERT_FILE']=str(d/'cert.pem')
        connection=env
        if os.environ.get('VD_TEST_TUNNEL')=='1':
            sys.dont_write_bytecode=True
            from native_gateway_test import gateway
            connection,_=clean.enter_context(gateway(env,'vnc',5900+num))
        client=child(['dotnet',str(dll),'vnc',str(5900+num),mode],env=dict(connection,VD_TEST_PASSWORD=password),
                     stdout=sp.PIPE,stderr=sp.STDOUT,stdin=sp.PIPE,text=True)
        wait=lines(client)
        def command(s):
            client.stdin.write(s+'\n');client.stdin.flush()
        wait('剪贴板支持 UTF-8')
        wait('frame 1 640x480')
        command('click');window('button 45 55')
        command('key');window('key a')
        command('offer');wait('已通知')
        time.sleep(.35)
        value=sp.check_output(['xclip','-selection','clipboard','-o'],env=env,timeout=6)
        assert value=='中文🌏𠮷\n第一行\t  '.encode(),repr(value)
        owner=child(['xclip','-selection','clipboard','-quiet','-i'],stdin=sp.PIPE,stdout=log,stderr=log,env=env)
        owner.stdin.write('中文🌏𠮷\n第二行\t  '.encode());owner.stdin.close()
        assert wait('receive ').endswith(' OK')
        time.sleep(1.2)
        command('quit')
        result=wait('done ')
        assert int(result.split()[1])>=3 and 'continuous=True' in result,result
        assert client.wait(10)==0
        print('PASS',scenario,'gateway' if connection is not env else 'direct',result,'mouse/keyboard/Unicode both ways',flush=True)
for m in sys.argv[1:] or ['Auto','AutoCertificate','AutoLoopback','LocalTunnel','TlsVnc','Certificate']:run(m)
