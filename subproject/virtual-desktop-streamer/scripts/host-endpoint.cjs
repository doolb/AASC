// 监听地址不能直接作为客户端目标；全网卡配置的本机维护操作使用回环。
function hostEndpoint(config) {
  if (config['listen-address'] !== undefined || config.port !== undefined) {
    if (typeof config['listen-address'] !== 'string' || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('无效监听地址或端口');
    const address = config['listen-address'] === '0.0.0.0' ? '127.0.0.1' : config['listen-address'];
    return `http://${address.includes(':') ? `[${address}]` : address}:${config.port}/`;
  }
  return config.prefix || 'http://127.0.0.1:38890/';
}
module.exports = {hostEndpoint};
