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

  it('支持鼠标移动、点击、中键锁敌、相对转向、滚轮与一键释放', async () => {
    const server = new WebSocketServer({ port: 0 });
    await once(server, 'listening');
    const received = [];
    server.on('connection', (socket) => {
      socket.on('message', (data) => {
        const msg = JSON.parse(data);
        received.push(msg);
        if (msg.type === 'session.authenticate') {
          socket.send(JSON.stringify({ type: 'session.ready', id: msg.id }));
        } else if (msg.type === 'input.send') {
          socket.send(JSON.stringify({ type: 'input.accepted', id: msg.id }));
        }
      });
    });
    let remote;
    try {
      remote = await RemoteGamepadClient.connect({ endpoint: `ws://127.0.0.1:${server.address().port}`, token: 'test' });
      await remote.click({ x: 0.5, y: 0.25, button: 'left', downTimeMs: 5 });
      await remote.middleClick({ downTimeMs: 5 });
      await remote.mouseRelative(40, -10);
      await remote.scroll(0, -12);
      await remote.releaseAll();
      const kinds = received.filter((m) => m.type === 'input.send').map((m) => [m.kind, m.code ?? m.x, m.y]);
      expect(kinds).toEqual([
        ['MouseMove', 0.5, 0.25],
        ['MouseDown', 1, undefined],
        ['MouseUp', 1, undefined],
        ['MouseDown', 3, undefined],
        ['MouseUp', 3, undefined],
        ['MouseRelative', 40, -10],
        ['Scroll', 0, -12],
        ['ReleaseAll', undefined, undefined],
      ]);
    } finally {
      remote?.close();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
