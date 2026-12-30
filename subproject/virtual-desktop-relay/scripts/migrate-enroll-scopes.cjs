'use strict';

const fs = require('node:fs/promises');
const { parseArgs } = require('node:util');
const { accountName } = require('../src/auth-accounts.cjs');
const { fingerprint, normalizeScopes, DEFAULT_ENROLL_SCOPES } = require('../src/directory.cjs');

// 仅迁移 v5/v6 中与上一版完全相同的默认授权。不能从设备名称、显示 IP 或列表顺序推导归属。
// 老文件没有“是否手动编辑”的标记，因此保守地要求授权项仅含旧默认字段，且保持原有顺序。
const legacy = ['media', 'input', 'clipboard', 'telemetry', 'files.read', 'files.write', 'port.forward'];
const oldKeys = new Set(['controller', 'host', 'access', 'scopes']);

function plan(snapshot, anchor) {
  if (![5, 6].includes(snapshot.version) || !Array.isArray(snapshot.devices) || !Array.isArray(snapshot.grants) ||
      (snapshot.version === 6 ? !Array.isArray(snapshot.revoked) : snapshot.revoked !== undefined)) {
    throw new Error('invalid_snapshot');
  }
  const revoked = new Set((snapshot.revoked ?? []).map(fingerprint));
  const devices = new Map();
  for (const record of snapshot.devices) {
    const id = fingerprint(record.id);
    if (devices.has(id) || revoked.has(id) || !['controller', 'host'].includes(record.role)) throw new Error('invalid_device');
    if (record.owner !== undefined && record.owner !== accountName(record.owner)) throw new Error('invalid_owner');
    devices.set(id, record);
  }
  const host = devices.get(fingerprint(anchor));
  if (host?.role !== 'host' || !host.owner) throw new Error('missing_owned_host');
  const pairs = new Set();
  let changed = 0;
  const grants = snapshot.grants.map(grant => {
    const controller = fingerprint(grant.controller);
    const target = fingerprint(grant.host);
    const from = devices.get(controller);
    const to = devices.get(target);
    const key = controller + ':' + target;
    if (from?.role !== 'controller' || to?.role !== 'host' || from.owner !== to.owner ||
        !['directory', 'original.control'].includes(grant.access) || pairs.has(key)) throw new Error('invalid_grant');
    pairs.add(key);
    if (grant.scopes !== undefined) normalizeScopes(grant.scopes);
    if (to.owner !== host.owner || grant.access !== 'original.control' || Object.keys(grant).some(k => !oldKeys.has(k)) ||
        grant.scopes?.length !== legacy.length || !legacy.every((value, index) => value === grant.scopes[index])) return grant;
    changed++;
    return { ...grant, scopes: [...DEFAULT_ENROLL_SCOPES] };
  });
  return { changed, candidate: { ...snapshot, grants } };
}

async function migrate(args) {
  const { values } = parseArgs({ args, options: {
    directory: { type: 'string' }, 'host-file': { type: 'string' }, output: { type: 'string' }, expected: { type: 'string' }
  } });
  const file = values.directory;
  const hostFile = values['host-file'];
  if (!file || !hostFile || (values.output === undefined) !== (values.expected === undefined)) throw new Error('invalid_arguments');
  const info = await fs.lstat(file);
  if (!info.isFile() || !(await fs.lstat(hostFile)).isFile()) throw new Error('regular_files_required');
  const { changed, candidate } = plan(JSON.parse(await fs.readFile(file, 'utf8')), (await fs.readFile(hostFile, 'utf8')).trim());
  if (values.output !== undefined) {
    if (String(changed) !== values.expected) throw new Error('unexpected_grant_count');
    // 故意不覆盖运行中的目录。由运维核验备份和停写状态后再原子切换。
    await fs.writeFile(values.output, JSON.stringify(candidate), { mode: 0o600, flag: 'wx' });
  }
  return { matched: changed, total: candidate.grants.length, written: values.output !== undefined };
}

module.exports = { plan, migrate };

if (require.main === module) {
  (async () => {
    try { console.log(JSON.stringify(await migrate(process.argv.slice(2)))); }
    catch (error) {
      // 错误可能含文件路径和授权内容，不在终端回显目录数据。
      console.error('无法生成权限候选，请核对快照、宿主归属、预计条数及输出文件是否已存在', error.code ?? '');
      process.exitCode = 1;
    }
  })();
}
