import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { NavigationPageRecognizer } from '../../src/recognition/index.js';
import { NavigationPackageRepository } from '../../src/package/package-repository.js';
import { WorldStateStore } from '../../src/computation/world-state.js';

const files = ['cloud-yihuan-daily', 'cloud-huanta-daily', 'cloud-endfield-daily',
  'netease-cloud-infinity-nikki', 'tower-of-fantasy-weekly', 'netease-cloud-ad-time'];
const hit = (score = 0.98) => ({ matched: true, score, rect: { x: 2, y: 3, width: 10, height: 8 } });
const asset = (id) => ({ id, dataBase64: Buffer.from(id).toString('base64') });
const state = (id, markers = [id]) => ({ id, topmost: id, markers: markers.map((assetId) => ({ assetId })) });
const frame = { buffer: Buffer.from('frame'), observedAt: 123, source: 'test' };

describe('云游戏导航包页面观察', () => {
  it('加载六包的知识记录，并用各包真实内嵌模板完成像素识别', async () => {
    const repository = new NavigationPackageRepository();
    for (const file of files) {
      const navigationPackage = await repository.load(resolve('data/packages', `${file}.nav.md`));
      expect(navigationPackage.operationalKnowledge.items.length).toBeGreaterThan(0);
      const page = navigationPackage.states.find((item) => item.markers?.length === 1);
      if (!page) {
        expect(file).toBe('netease-cloud-ad-time');
        const observer = new NavigationPageRecognizer({ navigationPackage });
        expect((await observer.observe(frame)).unknowns).toContain('page-unmatched');
        observer.dispose();
        continue;
      }
      const template = navigationPackage.assets.find((item) => item.id === page.markers[0].assetId);
      const observer = new NavigationPageRecognizer({ navigationPackage: { ...navigationPackage, states: [page] } });
      try {
        const result = await observer.observe(Buffer.from(template.dataBase64, 'base64'));
        expect(result.topmost).toBe(page.topmost);
        expect(result.confidence).toBeGreaterThan(0.99);
        expect(new WorldStateStore().apply(result).worldState.ui.topmost).toBe(page.topmost);
      } finally { observer.dispose(); }
    }
  }, 30000);

  it('同分候选保留未知，不沿用上一次页面', async () => {
    const observer = new NavigationPageRecognizer({ navigationPackage: {
      states: [state('a'), state('b')], assets: [asset('a'), asset('b')],
    }, matcher: { matchAll: async () => [hit(), hit(0.97)] } });
    const result = await observer.observe(frame);
    expect(result.ui).toEqual([]);
    expect(result.topmost).toBeNull();
    expect(result.unknowns).toContain('ambiguous-page');
    expect(result.observedAt).toBe(123);
  });

  it('要求所有页面标记命中，缺失或禁用素材不能确认页面', async () => {
    const observer = new NavigationPageRecognizer({ navigationPackage: {
      states: [state('a', ['a', 'missing']), state('b', ['b.disabled'])], assets: [asset('a'), asset('b.disabled')],
    }, matcher: { matchAll: async (buffer, templates) => { expect(templates).toHaveLength(1); return [hit()]; } } });
    const result = await observer.observe(frame);
    expect(result.ui).toEqual([]);
    expect(result.unknowns).toContain('missing-asset:missing');
  });

  it('去重共享标记，仅定位获胜页面按钮且不认定已完成', async () => {
    const calls = [];
    const observer = new NavigationPageRecognizer({ navigationPackage: {
      states: [{ ...state('a'), matches: [{ assetId: 'button', matchId: 'claim', gotoFlow: 'claim-flow' }] },
        state('b', ['a', 'other'])], assets: ['a', 'button', 'other'].map(asset),
    }, matcher: { matchAll: async (buffer, templates) => {
      calls.push(templates.length);
      return calls.length === 1 ? [hit(), { matched: false, score: 0.1 }] : [hit()];
    } } });
    const result = await observer.observe(frame);
    expect(calls).toEqual([2, 1]);
    expect(result.topmost).toBe('a');
    expect(result.buttons[0]).toMatchObject({ id: 'claim', gotoFlow: 'claim-flow', bounds: { x: 2, y: 3 } });
    expect(result.values).toEqual({});
    expect(result).not.toHaveProperty('completed');
  });

  it('失败后保留异常原因，不返回虚假识别成功', async () => {
    const observer = new NavigationPageRecognizer({ navigationPackage: { states: [state('a')], assets: [asset('a')] },
      matcher: { matchAll: async () => { throw new Error('bad image'); } } });
    await expect(observer.observe(frame)).rejects.toThrow('navigation page matching failed');
    await expect(observer.observe({})).rejects.toThrow('frame.buffer');
  });
});
