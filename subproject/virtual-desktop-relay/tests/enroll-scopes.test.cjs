'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Directory, DEFAULT_ENROLL_SCOPES, PLUGIN_SCOPES } = require('../src/directory.cjs');
const { plan, migrate } = require('../scripts/migrate-enroll-scopes.cjs');

const previous = ['media', 'input', 'clipboard', 'telemetry', 'files.read', 'files.write', 'port.forward'];
const expected = [...previous, 'input.touch', 'display', 'settings', 'power', 'apps', 'wake', 'media.turn', 'annotate', 'workstation.lock', 'audio.mute'];
const id = n => n.toString(16).padStart(64, '0');

async function sandbox(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vd-scopes-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('同账号新设备双向登记默认 17 项，跨账号和无主设备隔离，重新登记不恢复撤权', async t => {
  assert.deepEqual([...DEFAULT_ENROLL_SCOPES].sort(), [...expected].sort());
  assert.deepEqual(PLUGIN_SCOPES, new Set(expected));
  assert.ok(Object.isFrozen(DEFAULT_ENROLL_SCOPES));
  const file = path.join(await sandbox(t), 'directory.json');
  const directory = new Directory(file, id(0));
  const register = (n, role, owner) => directory.register({deviceId:id(n),name:'同名电脑',role}, {owner,autoGrantSameOwner:true});
  await register(1,'host','alice');
  await register(2,'controller','alice');
  await register(3,'host','alice');
  await register(4,'controller','bob');
  await register(5,'host',undefined);
  assert.equal(directory.grants.size, 2);
  for (const grant of directory.grants.values()) assert.deepEqual(grant.scopes, DEFAULT_ENROLL_SCOPES);
  await directory.permission({ controller:id(2), host:id(1), allowed:false });
  await directory.permission({ controller:id(2), host:id(3), allowed:true, scopes:['media'] });
  await register(2,'controller','alice');
  await register(1,'host','alice');
  const after = new Directory(file,id(0));
  await after.load();
  assert.equal(after.grants.size, 1);
  assert.deepEqual([...after.grants.values()][0].scopes, ['media']);
});

function snapshot() {
  const device = (n,role,owner) => ({ id:id(n), role, owner, name:'PC' });
  const pair = (a,b,extra) => ({ controller:id(a),host:id(b),access:'original.control',scopes:previous,...extra });
  return {
    version:6, revoked:[id(11)], wake:[],
    devices:[device(1,'controller','alice'), ...[2,3,4,5,6,7,8].map(n=>device(n,'host','alice')),
      device(9,'controller','bob'),device(10,'host','bob')],
    grants:[pair(1,2),pair(1,3,{expiresAt:2000000000}),pair(1,4,{scopes:['media']}),
      pair(1,5,{access:'directory'}),pair(1,6,{scopes:[...previous].reverse()}),
      pair(1,7,{note:'manual'}),pair(9,10)]
  };
}

test('旧默认授权定向替换，保留限时、降权、其他账号、扩展字段、吊销和未授权设备，重复执行幂等', () => {
  const original = snapshot();
  const {changed,candidate} = plan(original,id(2));
  assert.equal(changed,1);
  const reference = snapshot();
  reference.grants[0].scopes=[...DEFAULT_ENROLL_SCOPES];
  assert.deepEqual(candidate,reference);
  assert.deepEqual(original,snapshot());
  assert.equal(plan(candidate,id(2)).changed,0);
  assert.throws(()=>plan(original,id(1)), /missing_owned_host/);
  assert.throws(()=>plan(original,id(11)), /missing_owned_host/);
  original.grants[0].host=id(10);
  assert.throws(()=>plan(original,id(2)), /invalid_grant/);
});

test('默认只读，必须给匹配数和新的排他输出路径，不能覆盖源目录', async t => {
  const dir=await sandbox(t);
  const source=path.join(dir,'directory.json'), anchor=path.join(dir,'host'), output=path.join(dir,'candidate.json');
  const data=snapshot();
  delete data.revoked;
  data.version=5;
  const args=['--directory',source,'--host-file',anchor];
  await fs.writeFile(source,JSON.stringify(data));
  await fs.writeFile(anchor,id(2));
  assert.deepEqual(await migrate(args),{matched:1,total:7,written:false});
  await assert.rejects(migrate([...args,'--expected','2','--output',output]),/unexpected_grant_count/);
  await assert.rejects(migrate([...args,'--expected','1','--output',source]),/EEXIST/);
  await migrate([...args,'--expected','1','--output',output]);
  assert.deepEqual(JSON.parse(await fs.readFile(source,'utf8')),data);
  const readback=new Directory(output,id(0));
  await readback.load();
  assert.equal(readback.grants.size,7);
  assert.deepEqual(readback.grants.get(id(1)+':'+id(2)).scopes,DEFAULT_ENROLL_SCOPES);
});
