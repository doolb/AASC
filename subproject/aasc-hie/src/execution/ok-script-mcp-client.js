import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { request } from 'node:http';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { requireInput } from './input-guard.js';

// 适配 ok-script 的本机 Streamable HTTP JSON 模式。这里只实现固定工具，不提供任意 RPC 或代码执行入口。
const versions = new Set(['2025-11-25', '2025-06-18', '2025-03-26']);
const maxBytes = 2 * 1024 * 1024;
const printable = /^[\x21-\x7e]{1,512}$/;
const endpoint = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/mcp$/;
const validPid = (value) => Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff;
const samePath = (a, b) => relative(a, b) === '';

// 对外只报告本模块定义的固定原因，保留原生异常或上游错误文本会暴露目录、请求头或脚本输出。
export class OkScriptError extends Error {}
const fail = (reason) => { throw new OkScriptError(reason); };

export function okScriptReason(error, fallback = 'ok-script-unavailable') {
  return error instanceof OkScriptError ? error.message : fallback;
}

function isAlive(pid) {
  // 信号 0 只查询进程是否存在，不给宿主发送终止信号。
  try { return process.kill(pid, 0); } catch { return false; }
}

async function localFile(root, path) {
  const fromRoot = relative(root, path);
  if (!fromRoot || isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('..' + sep)) {
    fail('ok-script-file-outside-project');
  }
  const info = await lstat(path);
  if (!info.isFile() || !samePath(path, await realpath(path))) fail('ok-script-unsafe-file');
  return info;
}

// 宿主配置只允许相对路径。目标只携带别名，不能自己提供 Python 源码、绝对路径或文件名。
export async function approvedTaskFile(projectDir, configured) {
  if (typeof configured !== 'string' || !/\.py$/i.test(configured)
    || isAbsolute(configured) || /[:\0]/.test(configured) || configured.split(/[\\/]/).includes('..')) {
    fail('ok-script-invalid-task-file');
  }
  try {
    const root = await realpath(projectDir);
    const path = resolve(root, configured);
    await localFile(root, path);
    return path;
  } catch { fail('ok-script-invalid-task-file'); }
}

async function readConnection(root, path, pid) {
  try {
    const file = await localFile(root, path);
    if (file.size > 64 * 1024) return null;
    const record = JSON.parse(await readFile(path, 'utf8'));
    const port = Number(typeof record.url === 'string' && record.url.match(endpoint)?.[1]);
    if (!port || port > 65535 || !validPid(record.pid) || (pid != null && pid !== record.pid)) return null;
    if (record.url !== 'http://127.0.0.1:' + port + '/mcp') return null;
    if (typeof record.token !== 'string' || !printable.test(record.token) || !isAlive(record.pid)) return null;
    if (record.project_directory != null && (!isAbsolute(record.project_directory)
      || !samePath(root, await realpath(record.project_directory)))) return null;
    return { pid: record.pid, port, token: record.token };
  } catch { return null; }
}

async function discover({ projectDir, pid }) {
  if (pid != null && !validPid(pid)) fail('ok-script-invalid-pid');
  const root = await realpath(projectDir);
  const dir = join(root, 'logs', 'mcp');
  const instances = join(dir, 'connections');
  const files = [join(dir, 'connection.json')];
  try {
    if (!samePath(instances, await realpath(instances))) fail('ok-script-unsafe-directory');
    for (const entry of await readdir(instances, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.json')) files.push(join(instances, entry.name));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // 新版会同时写每进程文件和兼容文件。重复记录合并，发生冲突时绝不按修改时间猜选。
  const servers = new Map();
  for (const path of files) {
    const server = await readConnection(root, path, pid);
    if (!server) continue;
    const key = server.pid + ':' + server.port;
    if (servers.has(key) && servers.get(key).token !== server.token) fail('ok-script-conflicting-instance');
    servers.set(key, server);
  }
  if (!servers.size) fail('ok-script-instance-not-found');
  if (servers.size !== 1) fail('ok-script-ambiguous-instance');
  return servers.values().next().value;
}

// 固定 IPv4 回环与 /mcp，禁用代理、重定向和跨会话连接复用。总时限也覆盖异常的慢响应。
function exchange(server, headers, message, signal) {
  const body = message ? Buffer.from(JSON.stringify(message)) : null;
  return new Promise((resolveRequest, reject) => {
    const req = request({
      host: '127.0.0.1', port: server.port, path: '/mcp', agent: false,
      method: body ? 'POST' : 'DELETE', signal,
      headers: {
        Authorization: 'Bearer ' + server.token,
        Accept: 'application/json, text/event-stream',
        ...(body && { 'Content-Type': 'application/json', 'Content-Length': body.length }),
        ...headers,
      },
    }, async (response) => {
      try {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          response.destroy();
          fail(response.statusCode === 401 || response.statusCode === 403
            ? 'ok-script-auth-rejected' : 'ok-script-http-error');
        }
        let bytes = 0;
        const parts = [];
        for await (const chunk of response) {
          bytes += chunk.length;
          if (bytes > maxBytes) fail('ok-script-oversized-response');
          parts.push(chunk);
        }
        const session = response.headers['mcp-session-id'];
        if (session != null && !printable.test(session)) fail('ok-script-invalid-session');
        if (message?.id == null) return resolveRequest({ session });
        const type = response.headers['content-type'] ?? '';
        if (!/^application\/json\b/i.test(type)) fail('ok-script-json-response-required');
        const packet = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (packet?.jsonrpc !== '2.0' || packet.id !== message.id || packet.error || !packet.result) {
          fail('ok-script-invalid-reply');
        }
        resolveRequest({ session, result: packet.result });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

function unpack(result) {
  if (result.isError) fail('ok-script-tool-rejected');
  const structured = result.structuredContent;
  if (structured != null) {
    // Python SDK 将数组等非对象结果包装在 result 中。运行记录自身也有 result，不能丢掉 run_id。
    if (Object.keys(structured).length === 1 && Object.hasOwn(structured, 'result')) return structured.result;
    return structured;
  }
  if (!Array.isArray(result.content)) fail('ok-script-invalid-content');
  const values = result.content.map((item) => {
    if (item?.type !== 'text') fail('ok-script-invalid-content');
    try { return JSON.parse(item.text); } catch { fail('ok-script-invalid-content'); }
  });
  return values.length === 1 ? values[0] : values;
}

const knownStates = new Set(['queued', 'running', 'stopping', 'cancelled', 'failed', 'succeeded']);
export const isRunId = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);

function runSummary(value, expectedId) {
  if (!isRunId(value?.run_id) || (expectedId && expectedId !== value.run_id)
    || !knownStates.has(value.state) || (value.operation != null && value.operation !== 'run_task')) {
    fail('ok-script-invalid-run');
  }
  return { runId: value.run_id, state: value.state };
}

function registeredTasks(value) {
  const items = Array.isArray(value) ? value : [value];
  return items.map((item) => {
    if (typeof item?.task_id !== 'string' || !/^[\p{L}\p{N}_.-]{1,256}$/u.test(item.task_id)
      || !['trigger', 'onetime'].includes(item.kind)) fail('ok-script-invalid-task-list');
    return { taskId: item.task_id, kind: item.kind };
  });
}

/** 每次调用锁定一个服务实例。任何失败都不尝试重定向、重新发现实例或重放写请求。 */
export async function withOkScriptSession(options, signal, work) {
  const server = await discover(options);
  const headers = {};
  let sequence = 0;
  const rpc = async (method, params, active, notification = false) => {
    const deadline = AbortSignal.timeout(options.rpcTimeoutMs);
    const limit = active ? AbortSignal.any([active, deadline]) : deadline;
    const message = { jsonrpc: '2.0', method, params, ...(!notification && { id: ++sequence }) };
    try {
      const reply = await exchange(server, headers, message, limit);
      if (reply.session && method === 'initialize') headers['Mcp-Session-Id'] = reply.session;
      if (reply.session && reply.session !== headers['Mcp-Session-Id']) fail('ok-script-session-changed');
      return reply.result;
    } catch (error) {
      if (deadline.aborted) fail('ok-script-request-timeout');
      if (active?.aborted) fail('ok-script-request-aborted');
      if (error instanceof OkScriptError) throw error;
      fail('ok-script-transport-error');
    }
  };
  const call = async (name, args, active) =>
    unpack(await rpc('tools/call', { name, arguments: args }, active));

  try {
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: { name: 'aasc-hie', version: '0.1.0' },
    }, signal);
    if (!versions.has(init.protocolVersion) || init.serverInfo?.name !== 'ok-script' || !init.capabilities?.tools) {
      fail('ok-script-incompatible-server');
    }
    headers['MCP-Protocol-Version'] = init.protocolVersion;
    await rpc('notifications/initialized', {}, signal, true);
    return await work({
      list: async () => registeredTasks(await call('list_tasks', {}, signal)),
      status: async (id, active = signal) => {
        if (!isRunId(id)) fail('ok-script-invalid-run');
        return runSummary(await call('get_run_status', { run_id: id }, active), id);
      },
      start: async (file) => {
        requireInput('ok-script-start');
        // 发出前响应取消。发送后只受单次 RPC 时限约束，尽量先拿到 run_id，再由原会话合作取消。
        signal?.throwIfAborted();
        return runSummary(await call('run_task', { file_path: file }));
      },
      stop: async (id, active) => {
        requireInput('ok-script-stop');
        if (!isRunId(id)) fail('ok-script-invalid-run');
        return runSummary(await call('stop_task', { run_id: id }, active), id);
      },
    });
  } finally {
    // DELETE 只释放这次 MCP 会话。清理失败不能覆盖已经收到的战斗结果。
    if (headers['Mcp-Session-Id']) {
      try { await exchange(server, headers, null, AbortSignal.timeout(Math.min(options.rpcTimeoutMs, 1000))); }
      catch { /* 对无 DELETE 支持的服务，由服务端回收过期会话。 */ }
    }
  }
}
