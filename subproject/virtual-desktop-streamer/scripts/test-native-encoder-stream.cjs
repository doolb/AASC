// 收集完整fMP4 box，再按协议停止并等待pong，避免截断视频或让下一轮与清理竞争。
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');
const outputDirectory = path.resolve(process.env.VD_TEST_OUTPUT || path.join(__dirname, '../artifacts/native-stream-test'));
fs.mkdirSync(outputDirectory, { recursive: true });
const output = path.join(outputDirectory, 'native-stream.mp4');
const report = path.join(outputDirectory, 'capture.json');
fs.rmSync(output, { force: true });
fs.writeFileSync(report, JSON.stringify({ ok: false, stage: 'running' }));
const token = fs.readFileSync(process.env.VD_TEST_TOKEN_FILE || path.join(__dirname, '../artifacts/.codec-auth'), 'utf8').trim();
const socket = new WebSocket(process.env.VD_TEST_SOCKET || 'ws://127.0.0.1:38960/session');
const chunks = [];
let packets = 0, started = 0, finished = false, pending = Buffer.alloc(0), fragments = 0;
let stopping = false, stopped = false, captureMs = 0;
const timer = setTimeout(() => finish('timeout'), 90000);
function finish(error) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (chunks.length) fs.writeFileSync(output, Buffer.concat(chunks));
    const result = { ok: !error, error, packets, fragments, stopped, bytes: chunks.reduce((n, b) => n + b.length, 0), captureMs };
    fs.writeFileSync(report, JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    socket.close();
    setTimeout(() => socket.terminate(), 1000).unref();
    if (error) process.exitCode = 1;
}
function receiveVideo(data) {
    if (stopping || data[0] !== 2) return;
    pending = Buffer.concat([pending, data.subarray(1)]);
    ++packets;
    while (pending.length >= 8) {
        const size = pending.readUInt32BE(0);
        if (size < 8 || size > 32 * 1024 * 1024) throw new Error('invalid MP4 box');
        if (pending.length < size) break;
        const box = pending.subarray(0, size);
        pending = pending.subarray(size);
        chunks.push(box);
        if (box.toString('ascii', 4, 8) !== 'mdat' || ++fragments < 60) continue;
        captureMs = Date.now() - started;
        stopping = true;
        socket.send(JSON.stringify({ type: 'video.stop' }));
        socket.send(JSON.stringify({ type: 'session.ping', id: 'after-video-stop' }));
        break;
    }
}
socket.on('open', () => socket.send(JSON.stringify({ type: 'session.authenticate', protocol: 2, token })));
socket.on('message', (data, binary) => {
    if (finished) return;
    try {
        if (binary) return receiveVideo(data);
        const message = JSON.parse(data);
        if (message.type === 'session.ready') {
            started = Date.now();
            socket.send(JSON.stringify({ type: 'video.start', id: 'codec-native' }));
        }
        if (message.type === 'session.pong' && message.id === 'after-video-stop') { stopped = true; finish(); }
        if (message.type === 'operation.error' || message.type === 'session.error') finish(message.error);
    } catch (error) { finish(error.message); }
});
socket.on('error', error => finish(error.message));
socket.on('close', () => { if (!finished) finish('connection closed before completed stop'); });
