// 仅用于协议、超时和崩溃测试的子进程，不用于模型质量验收。
const readline = require('node:readline');
const mode = process.argv[2];
const wav = (id) => {
  const audio = Buffer.alloc(52);
  audio.write('RIFF'); audio.writeUInt32LE(44, 4); audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(24000, 24); audio.writeUInt32LE(48000, 28); audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(8, 40);
  audio.writeInt16LE(Number(id), 44);
  return audio.toString('base64');
};
if (mode !== 'no-ready') console.log(JSON.stringify({ type: 'ready' }));
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  if (mode === 'crash') process.exit(2);
  if (mode === 'hang') return;
  setTimeout(() => console.log(JSON.stringify({ id: mode === 'bad-id' ? 'wrong' : request.id, audio: wav(request.id) })), 60);
});
