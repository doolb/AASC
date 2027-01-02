#!/usr/bin/env python3
"""在全新用户、PID 和网络命名空间内测试原生设备信令、目录授权、NAT 与 TURN。"""
from contextlib import ExitStack
from pathlib import Path
import json, os, secrets, shutil, subprocess as sp, sys, tempfile, time
sys.dont_write_bytecode=True
from native_gateway_test import base,client_dll,gateway_dll,identity

relay=base.parent/'virtual-desktop-relay'
modes=('directory','reverse','nat','udp','tcp')

# 临时目录和真实 Relay 模块仅在本机实验网络中使用。测试只为生成的两个身份放行。
relay_start="""
const { createServer, options } = require('./src/server.cjs')
const { createTurnLabAccount } = require('./scripts/create-turn-lab-account.cjs')
const [d,host,controller,...args] = process.argv.slice(1)
async function start() {
  await createTurnLabAccount(d)
  const config = options(args)
  config.allowLocalTurnPeers = true
  const { directory } = await createServer(config)
  await directory.register({deviceId:host,name:'host',role:'host'}, {owner:'turn-lab'})
  await directory.register({deviceId:controller,name:'client',role:'controller'}, {owner:'turn-lab'})
  await directory.permission({host,controller,allowed:true,access:'original.control'})
  console.log('test.ready')
}
start().catch(error => { console.error(error.message); process.exit(1) })
"""
echo_start="""
import socket
with socket.socket() as server:
    server.bind(('127.0.0.1',45961))
    server.listen()
    print('echo.ready',flush=True)
    while True:
        link,_=server.accept()
        with link:
            while data:=link.recv(4096):link.sendall(data)
"""

def trial(d,selected):
    # 必须为本次 unshare 建立的空网络，拒绝修改任一现有接口。
    if os.getpid()!=1 or os.getuid()!=0 or len(sp.check_output(['ip','-o','link']).splitlines())!=1:
        raise RuntimeError('需要独立的网络和 PID 命名空间')
    os.umask(0o077)
    ip='10.254.0.1'
    stun='stun:'+ip+':3478'
    uri='wss://'+ip+':38970'
    env={k:v for k,v in os.environ.items() if not k.startswith(('VD_TEST_','VD_NATIVE_')) and not k.lower().endswith('_proxy')}
    env.update(VD_TEST_PASSPHRASE=secrets.token_hex(16),VD_TEST_CERT=str(d/'client.pfx'),
               TMPDIR=str(d),DOTNET_NOLOGO='1',DOTNET_CLI_TELEMETRY_OPTOUT='1',DOTNET_PROCESSOR_COUNT='2')
    host=identity(d,env,'host')
    client=identity(d,env,'client')
    admin=identity(d,env,'admin')
    server=identity(d,env,'server','IP:'+ip+',DNS:gateway.invalid')
    env.update(VD_TEST_GW='38961',VD_TEST_PIN=server,VD_TEST_IP=ip,VD_TEST_DIR=uri+'/devices',
               VD_TEST_DIR_PIN=server,VD_TEST_HOST=host,VD_TEST_STUN=stun)
    def run(*args,**kwargs):
        return sp.run(args,env=env,cwd=d,timeout=20,check=True,**kwargs)
    run('openssl','genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out','grant.key',stderr=sp.DEVNULL)
    run('openssl','pkey','-in','grant.key','-pubout','-out','grant.pub')
    (d/'secret').write_text(env['VD_TEST_PASSPHRASE'])
    (d/'turn.key').write_text(secrets.token_hex(32))
    (d/'targets').write_text(json.dumps(dict(targets=[dict(id='demo',name='已授权',protocol='vnc',
        controllers=[client],address='127.0.0.1',port=45961)])))
    (d/'watch').write_text(json.dumps(dict(enabled=True,allowTurn=True,relayUrl=uri+'/rendezvous/host',
        relayFingerprint=server,stunServer=stun,certificatePath=str(d/'host.pfx'),certificatePasswordFile=str(d/'secret'))))
    run('ip','link','set','lo','up')
    run('ip','link','add','middle','type','bridge')
    run('ip','address','add',ip+'/24','dev','middle')
    run('ip','link','set','middle','up')
    def stop(p):
        if p.poll() is not None:return
        p.terminate()
        try:p.wait(3)
        except sp.TimeoutExpired:p.kill();p.wait()
    def spawn(stack,name,marker,cmd,cwd=d):
        path=d/(name+'.log')
        log=stack.enter_context(path.open('wb'))
        p=sp.Popen(cmd,env=env,cwd=cwd,stdout=log,stderr=log,stdin=sp.DEVNULL)
        stack.callback(stop,p)
        for _ in range(300):
            if marker in path.read_text(errors='replace'):return p
            if p.poll() is not None:break
            time.sleep(.1)
        raise RuntimeError(name+' 启动失败 '+str(p.poll())+' '+path.read_text(errors='replace')[-320:])
    def side(stack,n):
        def net(name):
            p=spawn(stack,name,'ready',['unshare','-n','sh','-ec','ip link set lo up; echo ready; exec sleep 760'])
            return str(p.pid),['nsenter','-t',str(p.pid),'-n']
        router,r=net('r'+n)
        endpoint,e=net('e'+n)
        run('ip','link','add','wan'+n,'type','veth','peer','name','wan','netns',router)
        run('ip','link','set','wan'+n,'master','middle')
        run('ip','link','set','wan'+n,'up')
        run('ip','link','add','lan','netns',router,'type','veth','peer','name','eth0','netns',endpoint)
        run(*r,'ip','address','add',f'10.254.0.{int(n)+1}/24','dev','wan')
        run(*r,'ip','address','add',f'10.{n}.0.1/24','dev','lan')
        for dev in ('wan','lan'):run(*r,'ip','link','set',dev,'up')
        run(*r,'sh','-ec','echo 1 >/proc/sys/net/ipv4/ip_forward')
        run(*r,'nft','-f','-',text=True,input="""
table ip lab {
    chain input { type filter hook input priority 0; policy drop; }
    chain restrict { type filter hook forward priority -10; policy accept; }
    chain forward {
        type filter hook forward priority 0; policy drop;
        iifname "lan" ip daddr 10.254.0.0/24 accept
        iifname "wan" ct state established,related accept
    }
    chain nat { type nat hook postrouting priority srcnat; oifname "wan" masquerade; }
}
""")
        addr=f'10.{n}.0.2'
        run(*e,'ip','address','add',addr+'/24','dev','eth0')
        run(*e,'ip','link','set','eth0','up')
        run(*e,'ip','route','add','default','via',f'10.{n}.0.1')
        return r,e,addr
    def check(stack,multi):
        tag='nat' if multi else 'single'
        routers=[]
        if multi:
            r,h,addr=side(stack,'1')
            q,c,_=side(stack,'2')
            routers=[r,q]
        else:
            h=c=[]
            addr=ip
        spawn(stack,'echo'+tag,'echo.ready',[*h,sys.executable,'-c',echo_start])
        spawn(stack,'gateway'+tag,'gateway.listening',[*h,'dotnet',gateway_dll,'--native-gateway',
              addr,'38961',d/'server.pfx',d/'secret',client,d/'targets',d/'grant.pub',host,d/'watch'])
        reverse=False
        for mode in selected:
            if (mode in ('nat','udp','tcp'))!=multi:continue
            if mode!='directory' and not reverse:
                spawn(stack,'reverse'+tag,'reverse.connected',[*h,'dotnet',gateway_dll,'--original-relay',
                    uri+'/rendezvous/host',server,d/'host.pfx',d/'secret',addr,'38961','gateway.invalid',server])
                reverse=True
            turn=mode in ('udp','tcp')
            for r in routers:
                run(*r,'nft','flush','chain','ip','lab','restrict')
                if turn:run(*r,'nft','add','rule','ip','lab','restrict','iifname','lan','ip','daddr','!=',ip,'drop')
                if mode=='tcp':run(*r,'nft','add','rule','ip','lab','restrict','iifname','lan','ip','protocol','udp','drop')
            kind='turn-'+mode if turn else 'udp-direct'
            print('线路验证',mode,flush=True)
            settings=dict(env,VD_TEST_REVERSE='1' if reverse else '0',VD_TEST_TURN='1' if turn else '0',VD_TEST_PATH_KIND=kind)
            sp.run([*c,'dotnet',client_dll,'gateway','roundtrip'],cwd=d,env=settings,timeout=170,check=True)
            print('PASS route',mode,flush=True)
    with ExitStack() as stack:
        turn_port='3478'
        turn_flags=['--builtin-turn','enabled','--turn-public-ip',ip,
                    '--turn-min-port','41300','--turn-max-port','41390']
        # 内置 TURN 仅处理 UDP。禁止 UDP 出站时，使用独立端口上的真实 coturn 监听 TCP。
        if 'tcp' in selected:
            turn_port='3479'
            turn_flags=['--turn-tcp-fallback','enabled']
            conf=[f'listening-ip={ip}',f'relay-ip={ip}','listening-port='+turn_port,
                  'min-port=41300','max-port=41390','realm=nat.invalid','fingerprint','use-auth-secret',
                  'static-auth-secret='+(d/'turn.key').read_text(),'no-cli','no-tls','no-dtls','no-tcp-relay',
                  'no-udp','total-quota=8','user-quota=2','relay-threads=1','no-software-attribute',
                  'no-auth-pings','no-multicast-peers','pidfile='+str(d/'turn.pid'),'userdb='+str(d/'turn.db'),
                  'log-file=stdout']
            (d/'turn.conf').write_text('\n'.join(conf)+'\n')
            turn=spawn(stack,'turn','',[os.environ.get('AASC_TURNSERVER','turnserver'),'-c',d/'turn.conf'])
            for _ in range(100):
                if turn.poll() is not None:raise RuntimeError('coturn 启动失败')
                if run('ss','-ltnH','sport','=',turn_port,capture_output=True).stdout:break
                time.sleep(.1)
            else:raise TimeoutError('coturn 未监听 TCP')
        spawn(stack,'directory','test.ready',['node','-e',relay_start,d,host,client,
            '--listen',ip,'--port','38970','--cert',d/'server.crt','--key',d/'server.key',
            '--admin',admin,'--data',d/'directory.json','--grant-key',d/'grant.key',
            '--auth-accounts',d/'lab-accounts.json','--rendezvous','enabled','--stun-listen',ip,'--stun-port','3478',
            *turn_flags,'--turn-secret-file',d/'turn.key','--turn-url',f'turn:{ip}:{turn_port}?transport=udp'],relay)
        for multi in (False,True):
            if any((x in ('nat','udp','tcp'))==multi for x in selected):
                with ExitStack() as group:check(group,multi)

def main():
    if sys.argv[1:2]==['--namespace']:
        trial(Path(sys.argv[2]),sys.argv[3:])
        return
    selected=[x for x in modes if not sys.argv[1:] or x in sys.argv[1:]]
    if not selected or set(sys.argv[1:])-set(modes):raise SystemExit('可选模式 '+' '.join(modes))
    if 'tcp' in selected and not shutil.which(os.environ.get('AASC_TURNSERVER','turnserver')):
        if sys.argv[1:]:raise SystemExit('TCP 验收需要 turnserver 或指定 AASC_TURNSERVER')
        print('缺少 coturn，跳过 TCP 验收',flush=True)
        selected.remove('tcp')
    for group in ([x for x in selected if x!='tcp'],[x for x in selected if x=='tcp']):
        if not group:continue
        with tempfile.TemporaryDirectory(prefix='vd-route-',dir=base.parents[1]/'tmp/ai') as d:
            sp.run(['unshare','--user','--map-root-user','--net','--pid','--fork','--mount-proc','--kill-child',
                sys.executable,Path(__file__).resolve(),'--namespace',d,*group],check=True,timeout=940)

if __name__=='__main__':main()
