#!/usr/bin/env python3
"""隔离 Xvnc 重放测试，绝不连接已有桌面或读取本地剪贴板。"""
import argparse,json,os,queue,re,secrets,signal,statistics,subprocess as sp,sys,tempfile,threading,time
from contextlib import ExitStack
from pathlib import Path
sys.dont_write_bytecode=True
from native_vnc_fixture import proc,cpu,desktop

base=Path(__file__).resolve().parents[1]
dll=base/'tests/NativeDesktopSmoke/bin/Release/net10.0/NativeDesktopSmoke.dll'
# 参数固定为 ZRLE、全色、TLSVnc。Linux 端测试的 VD 只更新内存帧缓冲。
def readlines(p):
    q=queue.Queue()
    def pump():
        for line in p.stdout:q.put((time.monotonic(),line.strip()))
        q.put((time.monotonic(),None))
    threading.Thread(target=pump,daemon=True).start()
    return q

def read(q,prefix):
    deadline=time.monotonic()+60
    while True:
        _,text=q.get(timeout=max(.05,deadline-time.monotonic()))
        if text is None:raise RuntimeError('进程已结束 '+prefix)
        if text.startswith(prefix):return text

def traffic(port):
    info=sp.check_output(['ss','-tinH','sport','=',str(port)],text=True)
    def field(name):
        found=re.findall(r'\b'+name+r':(\d+)',info)
        if len(found)>1:raise RuntimeError('外部连接侵入了夹具')
        return int(found[0]) if found else 0
    return field('bytes_acked'),field('bytes_received')

scene_code="""
import math,sys,time,tkinter as tk
kind=sys.argv[1]
root=tk.Tk()
root.overrideredirect(True)
root.geometry('960x620+20+10')
panel=tk.Canvas(root,width=960,height=620,bg='#f6f7f9',highlightthickness=0)
panel.pack()
for i in range(35):
    panel.create_text(32,i*23+4,anchor='nw',font=('sans',12),
      text=f'{i:02d}  Quarter 3    Remote desktop interaction report       {i*1757:07d}    08/31   Desktop   {i+51}.3%')
root.update()
print('ready',flush=True)
start=time.monotonic()
def move():
    angle=(time.monotonic()-start)*1.7
    if kind=='drag':root.geometry(f'+{int(480+430*math.sin(angle))}+{int(230+200*math.cos(angle))}')
    else:panel.yview_moveto(.10+.09*math.sin(angle))
    root.after(33,move)
panel.configure(scrollregion=(0,0,960,820))
move()
root.mainloop()
"""

office_host=base.parent/'virtual-desktop-streamer-rebuild/tools/LinuxUnifiedHost/bin/Release/net10.0/LinuxUnifiedHost'
office_client=base/'tests/OfficeLocalSmoke/bin/Release/net10.0/OfficeLocalSmoke.dll'
tiers=['office-economy','office-balanced','office-lossless']

def isolate():
    # 父进程为办公样本单独创建网络、用户及 PID 名字空间。绝不向已有的宿主发送令牌。
    if os.getpid()!=1 or os.getuid()!=0 or os.getppid()!=0:raise RuntimeError('办公对照需要独立名字空间')
    links=sp.check_output(['ip','-o','link','show'],text=True).splitlines()
    if len(links)!=1 or 'lo:' not in links[0]:raise RuntimeError('只允许回环接口')
    sp.run(['ip','link','set','lo','up'],check=True)
    if sp.check_output(['ss','-lntH','sport','=','38960']):raise RuntimeError('临时端口冲突')

def start_office(stack,d,env,log,tier,times):
    plugin=d/'plugin'
    plugin.mkdir(mode=0o700)
    token=secrets.token_hex(24)
    file=plugin/'plugin-token.txt'
    file.touch(mode=0o600)
    file.write_text(token)
    env.update(XDG_RUNTIME_DIR=str(d),DOTNET_PROCESSOR_COUNT='2',VD_LOCAL_OFFICE_PROBE='1',
               VD_LOCAL_TIER=tier,VD_ACCOUNT='vd-isolated-01')
    times['host']=proc(stack,[office_host,'--plugin-address','127.0.0.1','--plugin-dir',str(plugin),
        '--no-clipboard','--width','1920','--height','1080','--fps','60'],
        env=env,stdin=sp.DEVNULL,stdout=log,stderr=log)
    end=time.monotonic()+60
    while 'plugin ready' not in (d/'log').read_text(errors='replace'):
        cpu(times['host'])
        if time.monotonic()>=end:raise TimeoutError('临时办公宿主未就绪')
        time.sleep(.25)
    times['client']=client=proc(stack,['dotnet',office_client],env=env,stdin=sp.PIPE,
                               stdout=sp.PIPE,stderr=log,text=True)
    q=readlines(client)
    client.stdin.write(token+'\n')
    client.stdin.flush()
    first=read(q,'frame 1 1920x1080')
    return client,q,first.split()[-1]

def sample(d,kind,viewer,seconds,warm,trial):
    with ExitStack() as stack:
        log=stack.enter_context((d/'log').open('wb'))
        office=viewer in tiers
        server,env,port,password,secret=desktop(d,stack,log,office=office)
        times={'xvnc' if office else 'server':server}
        q=None
        if office:
            env={k:v for k,v in env.items() if not k.startswith(('VD_','ADB_','PULSE_','DBUS_','PIPEWIRE_','AASC_','XDG_RUNTIME','SSH_'))}
            client,q,first=start_office(stack,d,env,log,viewer.removeprefix('office-'),times)
        if viewer=='tiger':
            display,local,*_=desktop(d,stack,log)
            times['display']=display
            times['client']=proc(stack,['vncviewer','-Shared','-ViewOnly','-AutoSelect=0','-PreferredEncoding=ZRLE',
                '-FullColor=1','-AcceptClipboard=0','-SendClipboard=0','-SecurityTypes=TLSVnc','-passwd',str(secret),
                '127.0.0.1::'+str(port)],env=local,stdout=log,stderr=log)
            for _ in range(200):
                cpu(times['client'])
                if traffic(port)[0]>1024:break
                time.sleep(.2)
            else:raise TimeoutError('TigerVNC 没有请求画面')
        if viewer=='vd':
            client=proc(stack,['dotnet',dll,'vnc',str(port),'TlsVnc','benchmark'],stdout=sp.PIPE,stderr=log,
                env=dict(env,VD_TEST_PASSWORD=password),stdin=sp.PIPE,text=True)
            times['client']=client
            q=readlines(client)
            read(q,'frame 1 1920x1080')
        if kind=='gears':
            app=proc(stack,['stdbuf','-oL','glxgears','-geometry','300x300+96+96'],env=env,
                     stdout=sp.PIPE,stderr=log,text=True)
            times['scene']=app
            gears=readlines(app)
            # 至少一次报告，避免把驱动初始化算入稳定样本。
            while True:
                _,line=gears.get(timeout=40)
                if line is None:raise RuntimeError('glxgears 已退出')
                if ' FPS' in line:break
        if kind in ('drag','scroll'):
            app=proc(stack,[sys.executable,'-c',scene_code,kind],stdout=sp.PIPE,stderr=log,env=env,text=True)
            times['scene']=app
            read(readlines(app),'ready')
        def snapshot():
            if q is not None:
                client.stdin.write('stats\n');client.stdin.flush()
                _,frames,size,*sync=read(q,'stats ').split()
            else:frames=size='0';sync=[]
            return (time.monotonic(),{k:cpu(v) for k,v in times.items()},traffic(38960 if office else port),
                int(frames),int(size),int(sync[0]) if office else 0,traffic(port) if office else ())
        time.sleep(warm)
        begin,cpu0,net0,n0,b0,r0,f0=snapshot()
        time.sleep(seconds)
        end,cpu1,net1,n1,b1,r1,f1=snapshot()
        elapsed=end-begin
        if viewer!='none' and (not net1[0] or net1[0]<net0[0]):raise RuntimeError('统计连接已关闭')
        data=dict(viewer=viewer,scene=kind,trial=trial,seconds=round(elapsed,2))
        for k in cpu0:data[k+'Cpu']=round(100*(cpu1[k]-cpu0[k])/elapsed,2)
        data['downKbps']=round(8*(net1[0]-net0[0])/elapsed/1000,2)
        data['upKbps']=round(8*(net1[1]-net0[1])/elapsed/1000,2)
        if viewer=='vd' or office:
            data.update(framebufferHz=round((n1-n0)/elapsed,2))
            data['wireKbps' if office else 'rfbKbps']=round(8*(b1-b0)/elapsed/1000,2)
            if office:
                data.update(first=first,resync=r1-r0,rfbTraffic=[b-a for a,b in zip(f0,f1)],
                    keepalive='xvnc keepalive ready' in (d/'log').read_text(errors='replace').lower())
            client.stdin.write('quit\n');client.stdin.flush()
            if client.wait(15)!=0:raise RuntimeError('VD 异常结束')
        if kind=='gears':
            fps=[]
            while not gears.empty():
                t,line=gears.get()
                if line and begin<t<=end and (found:=re.search(r'= *([0-9.]+) FPS',line)):fps.append(float(found[1]))
            if not fps:raise RuntimeError('没有可用的 glxgears 帧率报告')
            data.update(glxgearsFps=round(statistics.mean(fps),2))
        print(json.dumps(data),flush=True)
        return data

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds',type=int,default=60,choices=range(8,121),metavar='8..120')
    parser.add_argument('--warm',type=int,default=10,choices=range(0,21),metavar='0..20')
    parser.add_argument('--repeat',type=int,default=3,choices=range(1,6))
    parser.add_argument('--viewers',nargs='+',choices=['none','tiger','vd',*tiers],default=['none','tiger','vd'])
    parser.add_argument('--scenes',nargs='+',choices=['idle','scroll','drag','gears'],default=['idle','scroll','drag','gears'])
    parser.add_argument('--isolated-trial',type=int,choices=range(1,6),help=argparse.SUPPRESS)
    args=parser.parse_args()
    if 'vd' in args.viewers and not dll.is_file():raise SystemExit('请先执行 dotnet build tests/NativeDesktopSmoke -c Release')
    if set(tiers).intersection(args.viewers) and not (office_host.is_file() and office_client.is_file()):
        raise SystemExit('请先构建 Release 版 LinuxUnifiedHost 和 tests/OfficeLocalSmoke')
    if args.isolated_trial:
        if len(args.viewers)!=1 or args.viewers[0] not in tiers or len(args.scenes)!=1 or args.repeat!=1:
            parser.error('无效的单轮办公测量参数')
        isolate()
    def interrupted(*_):raise InterruptedError()
    signal.signal(signal.SIGTERM,interrupted)
    (base.parents[1]/'tmp/ai').mkdir(parents=True,exist_ok=True)
    for trial in range(1,args.repeat+1):
        for scene in args.scenes:
            for viewer in args.viewers[::1 if trial%2 else -1]:
                if viewer=='none' and scene!='gears':continue
                if viewer in tiers and not args.isolated_trial:
                    sp.run(['unshare','--user','--map-root-user','--net','--pid','--fork','--mount-proc','--kill-child',
                            sys.executable,'-u','-B',__file__,'--viewers',viewer,'--repeat','1','--scenes',scene,
                            '--warm',str(args.warm),'--seconds',str(args.seconds),'--isolated-trial',str(trial)],
                            check=True,timeout=390)
                    continue
                with tempfile.TemporaryDirectory(prefix='vd-perf-',dir=base.parents[1]/'tmp/ai') as directory:
                    d=Path(directory)
                    try:sample(d,scene,viewer,args.seconds,args.warm,args.isolated_trial or trial)
                    except Exception:
                        # 不输出办公配置或认证日志。
                        if not args.isolated_trial:print((d/'log').read_text(errors='replace')[-800:],file=sys.stderr)
                        raise

if __name__=='__main__':main()
