const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function main() {
  const folder = process.argv[2];
  const tokenFile = process.argv[3] === '--token-file' ? process.argv[4] : null;
  if (!folder || (process.argv.length !== 3 && !(process.argv.length === 5 && tokenFile))) throw new Error('用法：npm run init -- <新的私有配置目录> [--token-file <自己的私有令牌文件>]');
  // 用户值从私有文件读取，避免令牌原文进入 shell 历史和进程参数。
  const token = tokenFile ? await fs.readFile(path.resolve(tokenFile), 'utf8') : crypto.randomBytes(32).toString('hex');
  if (!token) throw new Error('令牌尚未设置');
  const root = path.resolve(folder);
  // 只创建全新目录，凭据不能误覆盖既有配置，也不要把此目录放进 Git。
  await fs.mkdir(path.dirname(root), { recursive: true, mode: 0o700 });
  await fs.mkdir(root, { mode: 0o700 });
  const config = {
    enabled: false,
    'listen-address': '127.0.0.1',
    port: 38890,
    allowLanHttp: false,
    tokenSha256: crypto.createHash('sha256').update(token).digest('hex'),
    maxUploadBytes: 16 * 1024 * 1024
  };
  await fs.writeFile(path.join(root, 'admin-token.txt'), token, { mode: 0o600, flag: 'wx' });
  await fs.writeFile(path.join(root, 'host.json'), JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(`配置已写入 ${root}；管理默认关闭。令牌保存在 admin-token.txt，请限制 Windows ACL。`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
