import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OkScriptMcpBridge } from '../../src/execution/ok-script-mcp-bridge.js';
import { withInputMode } from '../../src/execution/input-guard.js';

const runId = 'a'.repeat(32);
const run = (state) => ({ run_id: runId, state, operation: 'run_task', result: 'private-output' });
const profile = { id: 'endfield-pc-daily', platform: 'windows-vd', gameId: 'endfield', utcOffsetMinutes: 480 };
const now = () => Date.UTC(2026, 11, 29, 4);
const context = { date: '2026-12-29', account: 'sample', accountVerified: true, stateVerified: true, gameId: 'endfield' };
const goal = { dryRun: false, taskKey: 'single', requestId: 'request-one', context };
const cleanup = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()();
});

function vision(before = '', after = '作战成功') {
  let frameSeq = 0;
  return {
    async captureFresh() { return { capturedAt: now() + ++frameSeq, frameSeq, anomaly: 'none' }; },
    async readRoiOcr(packet) { return { text: packet.frameSeq === 1 ? before : after }; },
  };
}

// 模拟器不运行 Python、实际游戏或设备驱动。只在本机临时目录建立协议样本。
async function fixture(tool, extra = {}) {
  const root = await mkdtemp(join(tmpdir(), 'aasc-ok-mcp-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const logs = join(root, 'logs', 'mcp');
  const files = join(logs, 'connections');
  await mkdir(files, { recursive: true });
  const task = join(root, 'single.py');
  await writeFile(task, '# placeholder');
  const calls = [];
  const methods = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.authorization !== 'Bearer test-private') return res.writeHead(401).end();
      if (req.method === 'DELETE') return res.writeHead(204).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString());
      methods.push(method);
      const send = (result) => res.writeHead(200, {
        'Content-Type': 'application/json', 'Mcp-Session-Id': 'local-session',
      }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      if (method === 'initialize') {
        return send({ protocolVersion: '2025-06-18', serverInfo: { name: 'ok-script' }, capabilities: { tools: {} } });
      }
      if (req.headers['mcp-session-id'] !== 'local-session'
        || req.headers['mcp-protocol-version'] !== '2025-06-18') return res.writeHead(400).end();
      if (method === 'notifications/initialized') return res.writeHead(202).end();
      if (method !== 'tools/call') return res.writeHead(403).end();
      calls.push(params);
      const result = await tool(params.name, params.arguments);
      if (result === null) return res.destroy();
      return send(result?.content || result?.isError ? result : { structuredContent: result });
    } catch { res.writeHead(500).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => new Promise((done) => { server.close(done); server.closeAllConnections(); }));
  const connection = {
    pid: process.pid, url: 'http://127.0.0.1:' + server.address().port + '/mcp', token: 'test-private',
    project_directory: root,
  };
  const file = join(files, 'instance.json');
  await writeFile(file, JSON.stringify(connection));
  const options = {
    projectDir: root, taskFiles: { single: 'single.py' }, journalDir: join(root, 'private'),
    pollIntervalMs: 50, stopTimeoutMs: 600, now, ...extra,
  };
  return { connection, file, logs, calls, methods, task, options, bridge: new OkScriptMcpBridge(options) };
}

describe('ok-script 本机 MCP 战斗桥接', () => {
  it('默认及父级只读都不建连接，别名不允许直接传路径', async () => {
    const { bridge, methods } = await fixture(() => run('running'));
    expect(await bridge.runBattle(profile, { taskKey: 'single' })).toMatchObject({ status: 'dry-run' });
    expect(await withInputMode(true, () => bridge.runBattle(profile, goal))).toMatchObject({ status: 'dry-run' });
    expect((await bridge.runBattle(profile, { ...goal, taskKey: 'single.py' })).status).toBe('blocked');
    expect(methods).toEqual([]);
  });

  it('兼容连接文件去重，返回的注册 ID 与可运行文件别名相互独立', async () => {
    const { bridge, connection, logs, methods } = await fixture(() => ({
      result: [{ task_id: 'example.Other', kind: 'trigger', file_path: 'private-path' }],
    }));
    await writeFile(join(logs, 'connection.json'), JSON.stringify(connection));
    expect(await bridge.listTasks()).toEqual({
      status: 'ready', taskKeys: ['single'], tasks: [{ taskId: 'example.Other', kind: 'trigger' }],
    });
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
  });

  it('拒绝多个实例、外部地址和越界任务，不向其他服务发出请求', async () => {
    const { bridge, connection, file, logs, methods, options } = await fixture(() => run('running'));
    const legacy = join(logs, 'connection.json');
    await writeFile(legacy, JSON.stringify({ ...connection, url: 'http://127.0.0.1:1/mcp' }));
    expect((await bridge.listTasks()).reason).toBe('ok-script-ambiguous-instance');
    await writeFile(legacy, '{}');
    await writeFile(file, JSON.stringify({ ...connection, url: 'http://example.invalid:8080/mcp' }));
    expect((await bridge.listTasks()).reason).toBe('ok-script-instance-not-found');
    const unsafe = new OkScriptMcpBridge({ ...options, taskFiles: { single: '../other.py' } });
    expect((await unsafe.runBattle(profile, goal)).reason).toBe('ok-script-invalid-task-file');
    expect(methods).toEqual([]);
  });

  it('只启动已批准文件，核对新结算帧，重启后相同请求不再提交', async () => {
    const { bridge, calls, task, options } = await fixture((name) => name === 'run_task'
      ? run('queued') : { content: [{ type: 'text', text: JSON.stringify(run('succeeded')) }] }, { vision: vision() });
    const result = await bridge.runBattle(profile, goal);
    expect(result).toMatchObject({ status: 'completed', runId, settlement: { matched: true } });
    expect(JSON.stringify(result)).not.toContain('private');
    expect((await new OkScriptMcpBridge(options).runBattle(profile, goal)).status).toBe('already-completed');
    expect(calls).toEqual([
      { name: 'run_task', arguments: { file_path: task } },
      { name: 'get_run_status', arguments: { run_id: runId } },
    ]);
  });

  it('启动回执丢失时保留占位，重试同一请求不会再开一场', async () => {
    const { bridge, calls, options } = await fixture(() => null);
    expect((await bridge.runBattle(profile, goal)).reason).toBe('ok-script-start-unconfirmed');
    expect((await new OkScriptMcpBridge(options).runBattle(profile, goal)).status).toBe('uncertain');
    expect(calls.map((c) => c.name)).toEqual(['run_task']);
  });

  it('脚本结束时没有明确成功证据，只报告未确认，重入只查状态', async () => {
    const { bridge, calls } = await fixture(() => run('succeeded'), { vision: vision('', '领取奖励') });
    expect((await bridge.runBattle(profile, goal)).reason).toBe('ok-script-settlement-unverified');
    expect((await bridge.runBattle(profile, goal)).reason).toBe('ok-script-prior-request');
    expect(calls.map((c) => c.name)).toEqual(['run_task', 'get_run_status']);
  });

  it('旧结算或提交前身份变化都不提交', async () => {
    const { bridge, calls } = await fixture(() => run('succeeded'), { vision: vision('挑战成功', '') });
    expect((await bridge.runBattle(profile, goal)).reason).toBe('ok-script-existing-settlement');
    expect((await bridge.runBattle(profile, {
      ...goal, revalidate: async () => ({ ...context, account: 'another' }),
    })).reason).toBe('session-identity-changed');
    expect(calls).toEqual([]);
  });

  it('合作停止只作用于本次运行，等待 stopping 变成 cancelled', async () => {
    const stop = new AbortController();
    const { bridge, calls } = await fixture((name) => {
      if (name === 'run_task') {
        stop.abort();
        return run('running');
      }
      return run(name === 'stop_task' ? 'stopping' : 'cancelled');
    });
    const result = await bridge.runBattle(profile, { ...goal, signal: stop.signal });
    expect(result).toMatchObject({ status: 'cancelled', state: 'cancelled', runId });
    expect(calls.map((c) => c.name)).toEqual(['run_task', 'stop_task', 'get_run_status']);
    expect((await bridge.stopTask(runId, { dryRun: false })).status).toBe('blocked');
  });

  it('同一时间只能发起一场，停止请求不冒充已经停止', async () => {
    const { bridge, calls } = await fixture((name) => run(name === 'stop_task' ? 'cancelled' : 'running'));
    const running = bridge.runBattle(profile, goal);
    const second = await bridge.runBattle(profile, { ...goal, requestId: 'another' });
    expect(second.reason).toBe('ok-script-busy');
    for (let i = 0; i < 100 && !bridge.activeRunId; i += 1) await new Promise((done) => setTimeout(done, 10));
    expect((await bridge.stopTask(runId)).status).toBe('dry-run');
    expect((await bridge.stopTask(runId, { dryRun: false })).status).toBe('stopping');
    expect((await running).status).toBe('cancelled');
    expect(calls.filter((c) => c.name === 'stop_task')).toHaveLength(1);
  });

  it('超时后停止仍无终态，保留未确认结果', async () => {
    const { bridge, calls } = await fixture((name) => run(name === 'run_task' ? 'running' : 'stopping'), {
      stopTimeoutMs: 120,
    });
    const result = await bridge.runBattle(profile, { ...goal, timeoutMs: 500 });
    expect(result).toMatchObject({ status: 'uncertain', reason: 'ok-script-stop-unconfirmed' });
    expect(calls.filter((c) => c.name === 'run_task')).toHaveLength(1);
    expect(calls.filter((c) => c.name === 'stop_task')).toHaveLength(1);
  });

  it('拒绝错配的运行标识，工具异常不会外泄', async () => {
    const { bridge } = await fixture((name, args) => args.run_id === runId
      ? { ...run('succeeded'), run_id: 'b'.repeat(32) }
      : { isError: true, content: [{ type: 'text', text: 'private-error' }] });
    expect((await bridge.getRunStatus(runId)).reason).toBe('ok-script-invalid-run');
    expect(await bridge.getRunStatus('b'.repeat(32))).toEqual({
      status: 'blocked', reason: 'ok-script-tool-rejected',
    });
  });
});
