'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 普通测试只读模板，Windows 也能检查。这里的四种单元均为单行赋值，禁止重复键覆盖断言。
function readUnit(scope, name) {
  const file = path.join(__dirname, '..', 'deploy', 'systemd', scope === 'user' ? 'user' : '', name);
  const text = fs.readFileSync(file, 'utf8');
  const unit = Object.create(null);
  let section;
  for (const line of text.split(/\r?\n/).map(s => s.trim())) {
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const heading = line.match(/^\[(\w+)\]$/);
    if (heading) {
      section = unit[heading[1]] ??= Object.create(null);
      continue;
    }
    const split = line.indexOf('=');
    assert.ok(section && split > 0, name);
    const key = line.slice(0, split).trim();
    assert.ok(!Object.hasOwn(section, key), name + ' 重复 ' + key);
    section[key] = line.slice(split + 1).trim();
  }
  return unit;
}

for (const scope of ['system', 'user']) {
  const user = scope === 'user';
  test(scope + ' 主服务使用正确的启动目标和 UDP 443 权限', () => {
    const { Unit, Service, Install } = readUnit(scope, 'vd-relay.service');
    assert.equal(Install.WantedBy, user ? 'default.target' : 'multi-user.target');
    assert.equal(Service.User, user ? undefined : 'as');
    assert.equal(Service.WorkingDirectory, '/home/as/vd-relay-service');
    assert.equal(Service.ExecStart, '/bin/sh /home/as/vd-relay-service/start-public.sh');
    assert.equal(Service.Restart, 'always');
    assert.equal(Service.RestartSec, '5s');
    assert.equal(Service.TimeoutStopSec, '20s');
    assert.equal(Service.UMask, '0077');
    assert.equal(Service.LimitCORE, '0');
    assert.equal(Unit.StartLimitIntervalSec, '300');
    assert.equal(Unit.StartLimitBurst, '6');
    // 系统服务由管理器传递最小能力。用户服务依赖已配置的 Node 文件能力。
    assert.equal(Service.AmbientCapabilities, user ? undefined : 'CAP_NET_BIND_SERVICE');
    assert.equal(Service.CapabilityBoundingSet, user ? undefined : 'CAP_NET_BIND_SERVICE');
    assert.equal(Service.NoNewPrivileges, user ? undefined : 'yes');
    assert.equal(Service.PrivateTmp, user ? undefined : 'yes');
    assert.equal(Service.ProtectSystem, user ? undefined : 'full');
    assert.equal(Unit.After, user ? undefined : 'network-online.target');
    assert.equal(Unit.Wants, user ? undefined : 'network-online.target');
  });

  test(scope + ' 定时器随主服务启停，启动顺序只由检查服务约束', () => {
    const timer = readUnit(scope, 'vd-relay-health.timer');
    assert.equal(timer.Unit.After, undefined, '定时器等待主服务会与 timers.target 形成排序环');
    assert.equal(timer.Unit.PartOf, 'vd-relay.service');
    assert.equal(timer.Install.WantedBy, 'vd-relay.service');
    assert.equal(timer.Timer.OnActiveSec, '60s');
    assert.equal(timer.Timer.OnUnitActiveSec, '60s');
    assert.equal(timer.Timer.AccuracySec, '5s');
    const { Unit, Service } = readUnit(scope, 'vd-relay-health.service');
    assert.equal(Unit.After, 'vd-relay.service');
    assert.equal(Unit.Requisite, 'vd-relay.service');
    assert.equal(Unit.OnFailure, 'vd-relay-recover.service');
    assert.equal(Service.User, user ? undefined : 'as');
    assert.equal(Service.Type, 'oneshot');
    assert.equal(Service.NoNewPrivileges, 'yes');
    assert.equal(Service.TimeoutStartSec, '25s');
    // 两套模板都必须判断响应正文，避免反向代理的 200 错误页也通过检查。
    const probe = '/usr/bin/curl --noproxy "*" --fail --silent --max-time 4 --retry 2 --retry-all-errors --retry-delay 2 http://127.0.0.1:38970/vd-relay/healthz';
    assert.equal(Service.ExecStart, '/bin/sh -ec \'test "$$(' + probe + ')" = "{\\\\"ok\\\\":true}"\'');
  });

  test(scope + ' 限频恢复仅操作同一管理器内仍在运行的 Relay', () => {
    const { Unit, Service } = readUnit(scope, 'vd-relay-recover.service');
    assert.equal(Unit.StartLimitIntervalSec, '600');
    assert.equal(Unit.StartLimitBurst, '2');
    assert.equal(Service.Type, 'oneshot');
    assert.equal(Service.ExecStart, '/usr/bin/systemctl ' + (user ? '--user ' : '') + '--no-block try-restart vd-relay.service');
  });
}
