/** 同机同 HTTP 边界测速；Wine 只在隔离端口作为参考，结束后关闭。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const task = require('../../../src/apps/server/modules/task-engine/builtin-tasks/tts-server');
const root = path.resolve(__dirname, '../../..');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function treeMemory(pid) {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const own = Number(status.match(/^VmRSS:\s+(\d+)/mu)?.[1] || 0);
    const children = fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').trim().split(/\s+/u).filter(Boolean);
    return own + children.reduce((sum, child) => sum + treeMemory(child), 0);
  } catch (error) { return 0; }
}

async function main() {
  assert.ok(process.env.AASC_TTS_MODEL_LICENSE, '测速需要外部提供环境授权');
  const results = [];
  for (const engine of ['cpu', 'wine']) {
    const port = await freePort();
    let child;
    const runtime = task.createTtsServerRuntime({ params: { engine, port }, projectRoot: root, log: () => {},
      startTimeoutMs: 60000,
      spawnProcess: (file, args, options) => {
        child = spawn(file, args, { ...options, env: { ...options.env, TTS_WINE_WORKERS: '1', TTS_CPU_WORKERS: '1' } });
        return child;
      }
    });
    const record = { engine, workerCount: 1, samples: [], peakTreeRssKiB: 0 };
    const started = performance.now();
    await runtime.start();
    const timer = setInterval(() => { record.peakTreeRssKiB = Math.max(record.peakTreeRssKiB, treeMemory(child.pid)); }, 100);
    try {
      const deadline = Date.now() + 60000;
      let ready = false;
      while (Date.now() < deadline) {
        const status = await (await fetch(runtime.statusUrl)).json();
        if (status.readyWorkers === 1) { ready = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(ready);
      record.modelReadyMs = performance.now() - started;
      for (const text of ['你好，这是微软语音合成测试。', '今天天气很好，欢迎来到这里。']) {
        for (let repeat = 0; repeat < 4; repeat += 1) {
          const begin = performance.now();
          const response = await fetch(runtime.serviceUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, speed: 0 }) });
          assert.equal(response.status, 200);
          const audio = Buffer.from(await response.arrayBuffer());
          let dataBytes = 0;
          for (let offset = 12; offset + 8 <= audio.length;) {
            const size = audio.readUInt32LE(offset + 4);
            if (audio.toString('ascii', offset, offset + 4) === 'data') { dataBytes = size; break; }
            offset += 8 + size + size % 2;
          }
          assert.ok(dataBytes > 0);
          record.samples.push({ text, warmup: repeat === 0, ms: performance.now() - begin, seconds: dataBytes / 48000 });
        }
      }
      record.finalTreeRssKiB = treeMemory(child.pid);
      record.peakTreeRssKiB = Math.max(record.peakTreeRssKiB, record.finalTreeRssKiB);
      console.log(JSON.stringify(record));
      results.push(record);
    } finally {
      clearInterval(timer);
      await runtime.stop();
    }
  }
  const output = path.join(root, '3rd/microsoft-tts-vulkan-test/.cache/http-benchmark.json');
  fs.writeFileSync(output, JSON.stringify(results, null, 2));
  console.log(`测速报告：${output}`);
}
main().catch(() => { console.error('CPU/Wine 隔离对照测速失败'); process.exitCode = 1; });
