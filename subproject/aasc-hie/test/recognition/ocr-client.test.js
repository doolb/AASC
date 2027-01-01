import { describe, expect, it } from 'vitest';
import { OcrClient } from '../../src/recognition/ocr-client.js';

describe('OcrClient', () => {
  it('uses a 60 second default and respects explicitly configured timeouts', async () => {
    const timeouts = [];
    const request = async (url, body, options) => {
      timeouts.push(options.timeoutMs);
      return { statusCode: 200, body: JSON.stringify({ status: 'success', boxes: [] }) };
    };
    const client = new OcrClient({ request });
    await client.read(Buffer.from('screen'));
    await client.read(Buffer.from('screen'), { timeoutMs: 7000 });
    await new OcrClient({ request, timeoutMs: 9000 }).read(Buffer.from('screen'));
    expect(timeouts).toEqual([60000, 7000, 9000]);
  });
  it('sends image bytes and parses external OCR boxes', async () => {
    let requestUrl;
    let requestBody;
    const client = new OcrClient({
      baseUrl: 'http://127.0.0.1:8081',
      shortSide: 720,
      request: async (url, body) => {
        requestUrl = url;
        requestBody = body;
        return {
          statusCode: 200,
          body: JSON.stringify({
            status: 'success',
            imageWidth: 720,
            imageHeight: 1480,
            boxes: [{ text: '确认：放弃福利', score: 0.98, points: [[10, 20], { x: 110, y: 20 }] }],
          }),
        };
      },
    });

    await expect(client.read(Buffer.from('screen'))).resolves.toEqual({
      boxes: [{
        text: '确认：放弃福利',
        score: 0.98,
        points: [{ x: 10, y: 20 }, { x: 110, y: 20 }],
      }],
      imageWidth: 720,
      imageHeight: 1480,
    });
    expect(requestUrl).toBe('http://127.0.0.1:8081/api/vision/ocr');
    expect(JSON.parse(requestBody)).toEqual({
      imageBase64: Buffer.from('screen').toString('base64'),
      shortSide: 720,
    });
  });

  it('surfaces an external OCR error without requiring a running service', async () => {
    const client = new OcrClient({
      baseUrl: 'http://127.0.0.1:8081',
      request: async () => ({
        statusCode: 503,
        body: JSON.stringify({ status: 'error', message: 'no OCR display' }),
      }),
    });

    await expect(client.read(Buffer.from('screen'))).rejects.toThrow('no OCR display');
  });
});

describe('指定 OCR 执行端', () => {
  it('目标仅作用于当前实例，调用时调整短边不丢失目标', async () => {
    const bodies = [];
    const request = async (_url, body) => {
      const input = JSON.parse(body);
      bodies.push(input);
      return { statusCode: 200, body: JSON.stringify({ displayId: input.displayId ?? 'server-gpu', boxes: [] }) };
    };
    const selected = new OcrClient({ displayId: ' display-test ', shortSide: 512, request });
    const other = new OcrClient({ request });
    const frame = Buffer.from('test');
    await selected.read(frame, { shortSide: 256 });
    await other.read(frame);
    await selected.recognize(frame);
    expect(bodies[0]).toMatchObject({ displayId: 'display-test', shortSide: 256 });
    expect(bodies[1]).not.toHaveProperty('displayId');
    expect(bodies[2]).toMatchObject({ displayId: 'display-test', shortSide: 512 });
  });

  it.each(['', '  ', null, 12])('拒绝可能误触默认路由的目标 %j', displayId => {
    expect(() => new OcrClient({ displayId })).toThrow('OCR displayId');
  });

  it.each([undefined, 'server-gpu', 'display-other'])('拒绝无法匹配的回执 %j', async displayId => {
    const client = new OcrClient({ displayId: 'display-test', request: async () => ({
      statusCode: 200, body: JSON.stringify({ status: 'success', displayId, boxes: [{ text: '领取' }] }),
    }) });
    await expect(client.read(Buffer.from('test'))).rejects.toThrow('OCR displayId mismatch');
  });

  it('指定设备离线只请求一次，不回退到服务器', async () => {
    const targets = [];
    const client = new OcrClient({ displayId: 'display-test', request: async (_url, body) => {
      targets.push(JSON.parse(body).displayId);
      return { statusCode: 503, body: JSON.stringify({ status: 'error', message: '目标显示端不在线' }) };
    } });
    await expect(client.read(Buffer.from('test'))).rejects.toThrow('目标显示端不在线');
    expect(targets).toEqual(['display-test']);
  });
});
