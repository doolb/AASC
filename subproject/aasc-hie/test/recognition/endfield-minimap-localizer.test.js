import { describe, expect, it, vi } from 'vitest';
import { EndfieldMinimapLocalizer } from '../../src/recognition/endfield-minimap-localizer.js';

const calibrated = () => {
  const tracker = {
    worldImage: vi.fn((frame) => ({ ...frame.position, delete: vi.fn() })),
    minimapPosition: vi.fn((reference, frame) => ({
      position: { x: frame.position.x - reference.x, z: frame.position.z - reference.z },
      confidence: 0.99, observedAt: frame.observedAt,
    })),
  };
  const localizer = new EndfieldMinimapLocalizer(tracker);
  for (const mini of [{ x: 3, z: 0 }, { x: 0, z: 3 }, { x: 3, z: 2 }, { x: 2, z: -3 }]) {
    localizer.calibrate({
      status: 'progress', start: { position: { x: 0, z: 0 } }, end: { position: mini },
    }, { x: 0, z: 0 }, { x: mini.x * 0.8, z: mini.z * 1.1 });
  }
  return { localizer, tracker };
};

describe('连续小地图定位', () => {
  it('用实际位移标定尺度，跨关键帧和多步保持坐标并拒绝旧帧', () => {
    const { localizer } = calibrated();
    expect(localizer.transform.x[0]).toBeCloseTo(0.8);
    expect(localizer.transform.z[1]).toBeCloseTo(1.1);
    localizer.anchor({ position: { x: 0, z: 0 }, observedAt: 10 }, { x: 100, z: 200 });
    for (let index = 1; index <= 6; index += 1) {
      const observation = localizer.update({ position: { x: index, z: 0 }, observedAt: 10 + index * 200 });
      expect(observation.position.x).toBeCloseTo(100 + index * 0.8);
      expect(observation.position.z).toBeCloseTo(200);
    }
    expect(localizer.keyframes.length).toBeGreaterThan(1);
    expect(localizer.update({ position: { x: 6, z: 0 }, observedAt: 1000 })).toBeUndefined();
    const references = [...localizer.keyframes];
    localizer.close();
    for (const key of references) expect(key.image.delete).toHaveBeenCalledOnce();
  });

  it('回访邻近关键帧时校正位姿，匹配失败和间隔过大时要求重新定位', () => {
    const { localizer, tracker } = calibrated();
    localizer.anchor({ position: { x: 0, z: 0 }, observedAt: 0 }, { x: 100, z: 200 });
    localizer.update({ position: { x: 3.2, z: 0 }, observedAt: 200 });
    const revisited = localizer.update({ position: { x: 1.5, z: 0 }, observedAt: 400 });
    expect(revisited.corrected).toBe(true);
    expect(revisited.position.x).toBeCloseTo(101.2);
    tracker.minimapPosition.mockReturnValueOnce(undefined);
    expect(localizer.update({ position: { x: 1.6, z: 0 }, observedAt: 600 })).toBeUndefined();
    expect(localizer.update({ position: { x: 2, z: 0 }, observedAt: 2400 })).toBeUndefined();
    localizer.close();
  });

  it('单一方向的样本无法确定二维变换', () => {
    const localizer = new EndfieldMinimapLocalizer({});
    for (let index = 1; index <= 5; index += 1) {
      localizer.calibrate({
        status: 'progress', start: { position: { x: 0, z: 0 } }, end: { position: { x: index * 2, z: 0 } },
      }, { x: 0, z: 0 }, { x: index, z: 0 });
    }
    expect(localizer.transform).toBeUndefined();
  });
});
