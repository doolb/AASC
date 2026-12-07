import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { RemoteGamepadClient } from '../../src/execution/remote-gamepad-client.js';

describe('RemoteGamepad 短按控制', () => {
  it('截图及按键确认延迟时仍先发送松键', async () => {
    const server = new WebSocketServer({ port: 0 });
    await once(server, 'listening');
    const events = [];
    server.on('connection', (socket) => {
      socket.on('message', (data) => {
        const { type, id, kind } = JSON.parse(data);
        const send = (response, extra = {}) => socket.send(JSON.stringify({ type: response, id, ...extra }));
        if (type === 'session.authenticate') send('session.ready');
        if (kind === 'KeyDown') {
          events.push('down');
          setTimeout(() => {
            events.push('down-ack');
            send('input.accepted');
          }, 110);
        }
        if (kind === 'KeyUp') {
          events.push('up');
          send('input.accepted');
        }
        if (type === 'desktop.snapshot') {
          socket.send(Buffer.from([3, 5, 9]));
          send('desktop.ready', { data: '{"width":1280,"height":800}' });
        }
      });
    });
    let remote;
    try {
      remote = await RemoteGamepadClient.connect({ endpoint: `ws://127.0.0.1:${server.address().port}`, token: 'test' });
      let frame;
      const timing = await remote.hold([87], 30, async () => { frame = await remote.next(); });
      expect(events).toEqual(['down', 'up', 'down-ack']);
      expect(timing.releasedAt).toBeGreaterThan(timing.startedAt);
      expect(frame).toMatchObject({ width: 1280, height: 800, buffer: Buffer.from([5, 9]) });
    } finally {
      remote?.close();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
