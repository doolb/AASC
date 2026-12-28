'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { AccountStore, generateTotpSecret, generateRecoveryCodes } = require('../src/auth-accounts.cjs');

// 仅供隔离测试在新建临时目录中使用，不保留可登录的明文密码。
async function createTurnLabAccount(dir) {
  const store = new AccountStore(path.join(dir, 'lab-accounts.json'));
  await store.createAccount({
    account: 'turn-lab', role: 'admin', password: crypto.randomBytes(24).toString('hex'),
    totpSecret: generateTotpSecret(), recoveryHashes: generateRecoveryCodes(4).hashes
  });
}
module.exports = { createTurnLabAccount };
if (require.main === module) createTurnLabAccount(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
