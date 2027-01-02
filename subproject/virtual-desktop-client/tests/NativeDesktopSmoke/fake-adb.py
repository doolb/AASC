#!/usr/bin/env python3
"""只模拟预先定义的 Note 8 显示拓扑和二进制协议，不调用系统 adb。"""
import hashlib, os, re, socket, struct, sys, time
from pathlib import Path
from contextlib import ExitStack

d=Path(os.environ['VD_FAKE'])
args=sys.argv[1:]
assert args[:2]==['-s','fake-device']
args=args[2:]
log=d/'events'
def note(value):
    with log.open('a') as f:f.write(value+'\n')
def exact(sock,n):
    data=b''
    while len(data)<n:
        block=sock.recv(n-len(data))
        if not block:raise EOFError()
        data+=block
    return data
def snapshot():
    print('synthetic-id')
    print(os.environ.get('VD_API','28'))
    print('yes\n--VD-DISPLAY--')
    route=4 if (d/'route').exists() else 2
    for name,stack in [('内置屏幕',0),('Desktop',2),('HDMI 屏幕',route)]:
        print('  DisplayDeviceInfo{"'+name+'": mode 1}\n    mCurrentLayerStack='+str(stack))
    for i,name,w,h,kind in [(0,'内置屏幕',2220,1080,'BUILT_IN'),(2,'Desktop',1920,1080,'VIRTUAL'),(4,'HDMI 屏幕',1920,1080,'HDMI')]:
        print(f'    mDisplayId={i}\n    mLayerStack={i}\n    mHasContent={"false" if i==4 else "true"}\n    mPrimaryDisplayDevice={name}')
        rotation=1 if i==0 and (d/'rotate').exists() else 0
        if rotation:w,h=h,w
        state='OFF' if i==0 and (d/'preview-off').exists() else 'ON'
        print('    mOverrideDisplayInfo=DisplayInfo{"'+name+f'", uniqueId "test{i}", real {w} x {h}, rotation {rotation}, type {kind}, state {state}'+'}')
    print('--VD-DEX--\n    mDesktopDisplayId=2\n    mConnectedDisplay=DisplayInfo(id=4, HDMI, (1920x1080))')
    print('--VD-INPUT--\n        ViewportExternal:\n          Viewport: displayId=2, orientation=0, logicalFrame=[0, 0, 1920, 1080]')
    focus=0 if (d/'no-focus').exists() else int(os.environ.get('VD_FOCUS',0))
    print(f'mTopFocusedDisplayId={focus}')
def emulate(command):
    print(os.getpid(),flush=True)
    opts=dict(re.findall(r'(\w+)=([^ ]+)',command))
    assert 'com.genymobile.scrcpy.Server 4.1' in command
    opts.setdefault('audio','true')
    opts.setdefault('control','true')
    if opts['control']=='true':
        assert opts['power_on']=='false' and opts['clipboard_autosync']=='false'
    assert opts['tunnel_forward']=='true' and opts['cleanup']=='false'
    for key in ['send_stream_meta','send_dummy_byte','send_device_meta','send_frame_meta']:
        assert opts.get(key,'true')=='true'
    assert opts.get('video_codec','h264')=='h264'
    scid=opts['scid']
    entry=next(d.glob('mapping-*'+scid))
    binding=entry.read_text()
    unix=binding.startswith('localfilesystem:')
    addr=binding.split(':',1)[1] if unix else ('127.0.0.1',int(binding.split(':')[1]))
    display=int(opts['display_id'])
    assert display in (0,2)
    note(f"start {display} {opts['control']} {opts['audio']} {scid}")
    with ExitStack() as clean:
        server=clean.enter_context(socket.socket(socket.AF_UNIX if unix else socket.AF_INET))
        server.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
        server.bind(addr)
        server.listen()
        def accept():
            s=clean.enter_context(server.accept()[0]);s.settimeout(30);return s
        video=accept()
        video.sendall(b'\0')
        audio=accept() if opts['audio']=='true' else None
        control=accept() if opts['control']=='true' else None
        if os.environ.get('VD_SC_CASE')=='phone-slow-release':
            active=d/('active-'+scid)
            active.touch()
            clean.callback(active.unlink,missing_ok=True)
        sz=(384,216) if display==2 else (444,216)
        config=(d/f'{display}.sps').read_bytes()
        frame=(d/f'{display}.idr').read_bytes()
        def packet(flags,data):
            return struct.pack('>QI',flags,len(data))+data
        stream=b'fake'.ljust(64,b'\0')+b'h264'+struct.pack('>III',1<<31,*sz)+packet(1<<62,config)+packet((1<<61)+33221,frame)
        for start in range(0,len(stream),73):video.sendall(stream[start:start+73])
        if audio:
            audio.sendall(b'opus'+packet(1<<62,b'OpusHead')+packet(123,b'\xf8\xff\xfe'))
        if os.environ.get('VD_SC_CASE')=='phone-rotate' and display==0:
            import threading
            def rotate():
                for _ in range(600):
                    if (d/'rotate').exists():break
                    time.sleep(.05)
                else:return
                time.sleep(1.7)
                video.sendall(struct.pack('>III',1<<31,216,444)+packet(1<<62,(d/'portrait.sps').read_bytes())+
                    packet((1<<61)+63300,(d/'portrait.idr').read_bytes()))
            threading.Thread(target=rotate,daemon=True).start()
        if control:
            devices={}
            try:
                while True:
                    t=exact(control,1)[0]
                    if t==12:
                        head=exact(control,7);name=exact(control,head[6])
                        desc=exact(control,int.from_bytes(exact(control,2),'big'))
                        if name==b'VD Mouse' and len(desc)==67:kind='mouse'
                        elif name==b'VD Keyboard' and desc==bytes.fromhex('05010906A101050719E029E71500250175019508810275089501810105081901290575019505910275039501910105071900296515002565750895068100C0'):kind='keyboard'
                        else:raise Exception('device')
                        assert head[:2] not in devices
                        devices[head[:2]]=kind
                        note(kind+' create')
                    elif t==13:
                        header=exact(control,4)
                        report=exact(control,int.from_bytes(header[2:],'big'))
                        kind=devices[header[:2]]
                        note(kind+' '+' '.join(map(str,struct.unpack('Bbbbb' if kind=='mouse' else '8B',report))))
                    elif t==14:note(devices.pop(exact(control,2))+' destroy')
                    elif t==2:
                        b=exact(control,31)
                        px,py,w,h=struct.unpack('>IIHH',b[9:21])
                        if (w,h)!=sz:
                            assert display==0 and (d/'rotate').exists() and (w,h)==(216,444)
                            note(f'portrait {b[0]} {px} {py}')
                        else:note(f'touch {b[0]} {px} {py}')
                    elif t==0:
                        b=exact(control,13)
                        note(f'key {b[0]} '+str(int.from_bytes(b[1:5],'big')))
                    elif t==3:exact(control,20);note('scroll')
                    else:note('invalid');raise Exception('protocol')
            except EOFError:pass
        else:video.recv(1)
def transient(name):
    # 仅在明确选中的夹具中模拟 ADB 临时失败。每个阶段都只失败一次，并保留可断言的痕迹。
    if os.environ.get('VD_FAKE_RETRY')!='1':return
    try:(d/('interrupted-'+name)).touch(exist_ok=False)
    except FileExistsError:return
    raise SystemExit(1)

def mappings():
    for path in d.glob('mapping-*'):
        try:binding=path.read_text()
        except FileNotFoundError:continue
        yield path,binding

if args[0]=='push':
    assert args[2].startswith('/data/local/tmp/vd-scrcpy-') or re.fullmatch(
        r'/data/local/tmp/vd-dex-key-[0-9a-f]{32}\.dex',args[2])
    (d/Path(args[2]).name).write_bytes(Path(args[1]).read_bytes())
elif args[:2]==['forward','tcp:0']:
    with socket.socket() as probe:
        probe.bind(('127.0.0.1',0))
        port=probe.getsockname()[1]
    (d/f'mapping-{port}-{args[2][-8:]}').write_text('tcp:'+str(port))
    print(port)
elif args[:2]==['forward','--no-rebind']:
    assert args[2].startswith('localfilesystem:')
    folder=Path(args[2].split(':',1)[1]).parent
    assert folder.stat().st_mode & 0o077==0
    (d/f'mapping-local-{args[3][-8:]}').write_text(args[2])
elif args[:2]==['forward','--list']:
    if os.environ.get('VD_SC_CASE')=='phone-slow-release':
        # 每个绑定前两次查询模拟慢响应。每次均低于单次 2.5 秒限时，两路串行等待超过 8 秒。
        count=d/'list-count'
        current=int(count.read_text()) if count.exists() else 0
        count.write_text(str(current+1))
        if current%3!=2:
            time.sleep(1.9)
            raise SystemExit(1)
    transient('list')
    for p,binding in mappings():
        _,port,scid=p.name.split('-')
        print(f'other-device {binding} localabstract:scrcpy_ffffeded')
        print(f'fake-device {binding} localabstract:scrcpy_{scid}')
    print('fake-device tcp:61321 localabstract:scrcpy_feffffff')
elif args[:2]==['forward','--remove']:
    transient('remove')
    match=next((p for p,binding in mappings() if binding==args[2]),None)
    if match is None:
        (d/'wrong-target').touch()
        raise SystemExit(1)
    if os.environ.get('VD_SC_CASE')=='phone-slow-release':
        sid=match.name.split('-')[-1]
        if (d/('active-'+sid)).is_file():(d/('early-'+sid)).touch()
    match.unlink()
elif args[0]=='shell':
    if '--VD-DISPLAY--' in args[1]:snapshot()
    elif args[1:]==['getprop','ro.serialno']:print('synthetic-id')
    elif args[1]=='-T':
        m=re.fullmatch(r"""f=/data/local/tmp/(vd-dex-key-[0-9a-f]{32}\.dex); test "\$\(sha256sum \$f \| cut -d' ' -f1\)" = ([0-9a-fA-F]{64}) && CLASSPATH=\$f exec app_process / com\.aasc\.vd\.dex\.DexKeyboard 2""",args[2])
        assert m and hashlib.sha256((d/m[1]).read_bytes()).hexdigest()==m[2].lower()
        note('samsung open')
        while True:
            sys.stdout.buffer.write(b'\x01')
            sys.stdout.buffer.flush()
            packet=sys.stdin.buffer.read(2)
            if not packet:break
            assert len(packet)==2 and packet[0] in (0,1)
            note('samsung %d %d'%tuple(packet))
        note('samsung closed')
    elif args[1]=='sha256sum':print(hashlib.sha256((d/Path(args[2]).name).read_bytes()).hexdigest()+'  '+args[2])
    elif args[1].startswith('echo $$;'):emulate(args[1])
    elif args[1].startswith('f=/data/local/tmp/dex-mouse.dex;'):
        m=re.search(r'DexMouse 2 (tap|move) (\d+) (\d+)$',args[1])
        assert m
        note('dex '+' '.join(m.groups()))
        print('OK display=2 '+m[1]+' done')
    elif args[1]=='rm':
        transient('files')
        (d/Path(args[3]).name).unlink(missing_ok=True)
    else:raise Exception('unexpected shell')
else:raise Exception('unexpected command')
