/** 本机正式模型验收；必须显式提供授权，产物写入独立项目忽略的缓存目录。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const task = require('../../../src/apps/server/modules/task-engine/builtin-tasks/tts-server');
const tts = require('../../../src/external/tts/tts-service');
const cache = require('../../../src/external/tts/tts-audio-cache');
const root = path.resolve(__dirname, '../../..');
const output = fs.mkdtempSync(path.join(root, '3rd/microsoft-tts-vulkan-test/.cache/service-'));
const report = { experimental: false, cases: [], output };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) { if (await predicate()) return; await pause(30); }
  throw new Error('真实服务等待超时');
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function main() {
  assert.ok(process.env.AASC_TTS_MODEL_LICENSE, '真实测试必须提供环境授权');
  const port = await freePort();
  let child;
  const runtime = task.createTtsServerRuntime({
    projectRoot: root, params: { engine: 'cpu', port },
    spawnProcess: (...args) => { child = spawn(...args); return child; },
    log: () => {}
  });
  const begin = performance.now();
  await runtime.start();
  report.startupMs = performance.now() - begin;
  const base = `http://127.0.0.1:${port}`;
  const status = async () => (await fetch(`${base}/api/tts/status`)).json();
  const nativeIds = () => {
    if (process.platform !== 'linux') return [];
    try { return execFileSync('ps', ['-o', 'pid=', '--ppid', String(child.pid)], { encoding: 'utf8' }).trim().split(/\s+/u).filter(Boolean).map(Number); }
    catch (error) { return []; }
  };
  const synth = async (text, speed = 0) => {
    const start = performance.now();
    const response = await fetch(`${base}/api/tts`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, speed }) });
    assert.equal(response.status, 200, `合成失败: ${text.slice(0, 30)}`);
    const audio = Buffer.from(await response.arrayBuffer());
    assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
    assert.equal(audio.readUInt32LE(24), 24000); assert.equal(audio.readUInt16LE(22), 1);
    let dataBytes = null;
    for (let offset = 12; offset + 8 <= audio.length;) {
      const size = audio.readUInt32LE(offset + 4);
      assert.ok(offset + 8 + size <= audio.length);
      if (audio.toString('ascii', offset, offset + 4) === 'data') { dataBytes = size; break; }
      offset += 8 + size + (size & 1);
    }
    assert.ok(Number.isInteger(dataBytes) && dataBytes > 0 && dataBytes % 2 === 0);
    const record = { text, speed, ms: performance.now() - start, seconds: dataBytes / 48000 };
    report.cases.push(record);
    return { audio, record };
  };
  try {
    assert.equal((await status()).experimental, false);
    assert.deepEqual((await (await fetch(`${base}/api/voices`)).json()).data, ['Microsoft Xiaoxiao']);
    const texts = ['你好，这是微软语音合成测试。', '今天天气很好，欢迎来到这里。',
      '今天是2026年12月4日，完成了25%。', '现在是12:30，温度是-3.5度。',
      '重庆银行重新行走，音乐快乐。', '你好，hello world，CPU和GPU。',
      '“你好”；请问：你好？欢迎！再见……', '让汽车摧毁古怪。',
      'The quick brown fox jumps over the lazy dog.', "Don't stop, we're testing version 3.5.",
      'Extraordinary opportunities require careful preparation.', 'Dr. Smith bought 12 apples for $3.50.',
      '你好，this is a completely new English sentence！', '妈妈看看孩子的衣服，吃过饭了吗？',
      'The café serves tea.', '我很好，想买两把雨伞。', '一百零一个，第一百零一个。',
      '12:00，12:30:05，3/4，3-5，50%，100元，3.5kg。',
      '温度-3.5度，+3度，-5℃，32°F。', '五五五五，五五五五五，展览馆。',
      '安顿安顿，热闹热闹，看看书，聊聊天。', '请你挂挂红，大家碰碰杯，给机器散散热。',
      'A zygomorphic phonotactic pseudoword, quorvexial.', 'Read the record and record the result.', '很难', '难啊', '我很', '今天下雨明天天晴', '一不小心',
      '今天天气很好欢迎来到这里', '我们正在测试中文语音合成的完整上下文发音和连续声调', '我想你'.repeat(33), '我想你'.repeat(42) + '我', 'I bought 12 apples for $3.50.',
      "Don't stop，继续测试。", '你好，OpenAI。', '请记录version 3.5，并完成25%。', 'W 一。', 'WA 二。', 'florp 一。',
      '你好。世界。', 'Hello world. Next one.', '今天使用OpenAI 123元。明天去银行。', '  甲。\n\n乙。  ', '甲！\r\n乙？\t 丙。',
      'He said "hello beautiful world" today.', '他说：“今天下雨，明天天晴。”再见。',
      'Hello (beautiful world) today.', '甲，；乙。', '甲！？乙。', 'Hello... Next.', '甲……乙。', '甲：乙。',
      '"hello beautiful world" today.', '，乙。', '甲，！：乙。',
      '他说：“（今天下雨）明天天晴。”再见。', 'He said "hello beautiful world today.',
      "John's mother said 'hello beautiful world'.", '：乙。',
      'A well-known mother-in-law arrived.', 'U.S.A. and U.K. joined the U.N.',
      'Visit https://example.com or email test@example.com.', "I can't believe John's iPhone is ready.",
      '我读了《三体》这本书，【重点】是（黑暗森林）——非常精彩！',
      '今天温度是36.5℃，价格￥100，大约3~5天。',
      '迈克尔·杰克逊和A&B公司，2+3=5，价格€20或£15。',
      '面积10m²，计算2×3÷6，第Ⅱ章和α测试。',
      '请于2026-12-07 09:30拨打400-800-1234，订单号NO.2026001，折扣3/4（约75%）。',
      '他一个人去银行办了点儿事，没想到一不小心把重要的东西弄丢了，实在太不对劲儿了！',
      "On Dec. 7th, 2026, Mr. O'Connor's state-of-the-art AI/ML system ran at 99.9% uptime (v2.1.0-beta).",
      '小明问道：“你确定要买《红楼梦》吗？！”\n小红笑了笑——“当然啦……这可是经典中的经典！”',
      '北京市海淀区中关村南大街1号院3栋502室，请乘坐CA1234或G101次列车，时间14:00-16:30。',
      '实验数据：1,234,567.89元，增速-12.5%~+8.3%，比例16:9，速度300km/h，误差±0.01mm。',
      '请访问 http://192.168.1.100:8080/api/v1?id=42&ok=true 或检查 /var/log/app.log 文件。',
      'CEO和CTO在2025—2026年度Q4会议上讨论了Naïve Bayes、C++与Node.js的性能优化。',
      '若x≤10且y≥-5，则（x+y）×2=10；全角数字１２３４５和ＡＢＣ也要正常朗读。',
      '2026年12月7日星期一，中国队以3:2战胜对手，现场观众约5.6万人！',
      '单先生和解女士从安徽六安出发，经浙江台州前往广东番禺拜访曾教授与区医生。',
      '您的验证码是082419，请联系138-0013-8000，车牌京A·88888，股票代码600519或SH000001。',
      'Good morning, everyone! At 8:45 a.m., Prof. Müller announced: "Our Q3 revenue reached €4.2M (up 18.5% YoY); however, R&D costs rose too."',
      '他长得很高，背着沉重的行李在银行门口反复调整计划，还把数不清的藏书传给了乐于助人的孩子。',
      '新款笔记本配备16GB DDR5内存、1TB NVMe SSD、2560×1440@144Hz屏幕及Wi-Fi 6E，电池容量99.9Wh，H2O含量低于0.05ppm。',
      '今日待办：\n1、阅读《深入理解计算机系统》第3章；\n2、回复张经理的邮件（含2026年预算表）；\n3、晚上7点半去健身房！',
      '这是一段超过一百二十七个字符的连续中文长句，没有句号只有逗号，用来测试原版句子生产器与混语前处理在五百字符以内单段上的真实表现，看看当前独立前端会在哪一层被人为长度上限拦截，以及解除后能否直接输出完整且正确的音素序列，继续补充一些常见中文词汇和数字2026年12月6日，确保长度超过一百五十个字。'];
    let baseline;
    for (let index = 0; index < texts.length; index += 1) {
      const { audio } = await synth(texts[index]);
      fs.writeFileSync(path.join(output, `case-${index}.wav`), audio);
      if (!index) baseline = audio;
    }
    const speeds = {};
    for (let speed = -10; speed <= 10; speed += 1) speeds[speed] = (await synth('你好，这是语速测试。', speed)).record.seconds;
    // 原 Wine/Sonic 在 speed <= -7 时统一钳位至 1/3 倍速，-7..10 严格单调加速。
    for (const speed of [-10, -9, -8]) assert.equal(speeds[speed], speeds[-7]);
    for (let speed = -7; speed < 10; speed += 1) assert.ok(speeds[speed] > speeds[speed + 1], `语速 ${speed} 应慢于 ${speed + 1}`);
    report.speedDurations = speeds;
    const multiSpeeds={};
    for(const speed of [-10,-5,0,5,10])multiSpeeds[speed]=(await synth('你好。世界。',speed)).record.seconds;
    assert.ok(multiSpeeds[-10]>multiSpeeds[-5]&&multiSpeeds[-5]>multiSpeeds[0]&&multiSpeeds[0]>multiSpeeds[5]&&multiSpeeds[5]>multiSpeeds[10]);
    report.multiSpeedDurations=multiSpeeds;
    const multiConcurrent=await Promise.all(Array.from({length:4},()=>synth('今天使用OpenAI 123元。明天去银行。')));
    assert.ok(multiConcurrent.every(({audio})=>audio.equals(multiConcurrent[0].audio)));
    report.concurrentMulti4Identical=true;
    const concurrentStart = performance.now();
    const concurrent = await Promise.all(Array.from({ length: 12 }, () => synth(texts[0])));
    assert.ok(concurrent.every(({ audio }) => audio.equals(baseline)));
    report.concurrent12Ms = performance.now() - concurrentStart;
    const englishStart = performance.now();
    await Promise.all(Array.from({ length: 6 }, (_, index) => synth(`This is concurrent English request ${index}.`)));
    report.concurrentEnglish6Ms = performance.now() - englishStart;
    const long = await synth('欢迎使用语音服务，这是长文本合成测试。'.repeat(20));
    report.longText = long.record;
    fs.writeFileSync(path.join(output, 'long.wav'), long.audio);
    const over1024Text = 'The quick brown fox jumps over the lazy dog, reading《三体》at 36.5℃ for $3.50. '.repeat(14);
    assert.ok(over1024Text.length > 1024);
    const over1024 = await synth(over1024Text);
    report.over1024Text = over1024.record;
    fs.writeFileSync(path.join(output, 'over1024.wav'), over1024.audio);
    report.phase = 'active-disconnect';
    const beforeDisconnectIds = nativeIds();
    const controller = new AbortController();
    const aborted = fetch(`${base}/api/tts`, { method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '欢迎使用语音服务'.repeat(50) }) }).catch(() => null);
    await waitFor(async () => (await status()).workers.some((worker) => worker.busy));
    controller.abort(); await aborted;
    // 连接撤销会回收并重新初始化进程，不依赖旧进程完成计数判定恢复。
    await pause(100);
    await waitFor(async () => {
      const s = await status();
      const afterIds = nativeIds();
      return s.ready && !s.workers.some((worker) => worker.busy) &&
        s.readyWorkers === s.workerCount && (process.platform !== 'linux' ||
          beforeDisconnectIds.some((id) => !afterIds.includes(id)));
    });
    assert.ok((await synth(texts[0])).audio.equals(baseline));
    report.activeDisconnectRecovered = true;
    report.phase = 'native-crash';
    if (process.platform === 'linux') {
      const ids = nativeIds();
      assert.ok(ids[0] > 1); process.kill(ids[0], 'SIGKILL');
      await pause(60); await waitFor(async () => (await status()).ready);
      assert.ok((await synth(texts[0])).audio.equals(baseline));
      report.nativeCrashRecovered = true;
    }
    tts.init({ serviceUrl: runtime.serviceUrl, requestTimeoutMs: 60000 });
    report.phase = 'aasc-client';
    const name = await tts.generateTTS('你好，这是微软语音合成测试。');
    assert.ok(cache.getAudio(name).buffer.equals(baseline));
    report.aascHttpClientAndMemoryAudio = true;
    await synth('你好😀');
    for (const body of [{ text: '<speak>你好</speak>' }, { text: '你好', voice: 'other' }]) {
      const response = await fetch(`${base}/api/tts`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal(response.status, 422);
    }
    report.passed = true;
    report.phase = 'complete';
  } catch (error) {
    report.failure = error.code || error.message.slice(0, 200);
    throw error;
  } finally {
    await runtime.stop();
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify({ output, passed: report.passed, startupMs: report.startupMs,
    syntheses: report.cases.length, concurrent12Ms: report.concurrent12Ms,
    concurrentEnglish6Ms: report.concurrentEnglish6Ms,
    longTextMs: report.longText.ms, longAudioSeconds: report.longText.seconds,
    activeDisconnectRecovered: report.activeDisconnectRecovered, nativeCrashRecovered: report.nativeCrashRecovered,
    aascHttpClientAndMemoryAudio: report.aascHttpClientAndMemoryAudio }, null, 2));
}

main().catch(() => { console.error(`真实 CPU 验证失败；已保留本地报告 ${output}`); process.exitCode = 1; });
