// 所有可能触发动作的识别均绕过 dHash OCR 缓存，防止数字变化很小时误用旧值。
export const FULL_FRAME = [0, 0, 1, 1];
export const unsafeScreen = /登录验证|请先登录|登录失效|重新登录|扫码登录|账号登录|请输入密码|验证码|人机验证|同意.*(?:协议|条款)|用户协议|隐私政策|实名认证|购买时长|确认支付|授权登录/;
export const matchesAny = (text, patterns) => patterns?.some((p) => new RegExp(p).test(text)) ?? false;
export const matchesAll = (text, patterns) => (patterns ?? []).every((p) => new RegExp(p).test(text));
export const readArea = async (vision, packet, roi = FULL_FRAME, shortSide = 512) =>
  await vision.readRoiOcr(packet, roi, { shortSide, minScore: 0.8, bypassCache: true });

export const boxCenter = (box) => ({
  x: Math.round(box.bounds.x + box.bounds.width / 2),
  y: Math.round(box.bounds.y + box.bounds.height / 2),
});

// OCR 缺少多边形时视觉层仍能返回整块 ROI 供读字，但不能把区域中心当作按钮。
export function localizedBox(box, packet, minScore = .8) {
  if (!box?.bounds || (box.points && box.points.length < 2)) return false;
  if (box.score != null && (!Number.isFinite(box.score) || box.score < minScore)) return false;
  const { x, y, width, height } = box.bounds;
  return [x, y, width, height].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0
    && x + width <= packet.width && y + height <= packet.height;
}

export function containsPoint(roi, point, packet) {
  const x = point.normalized ? point.x : point.x / packet.width;
  const y = point.normalized ? point.y : point.y / packet.height;
  return x >= roi[0] && y >= roi[1] && x <= roi[2] && y <= roi[3];
}

export function locateButton(packet, ocr, spec) {
  if (!matchesAll(ocr.text, spec.requiredPatterns) || unsafeScreen.test(ocr.text)) return null;
  const candidates = (ocr.boxes ?? []).filter((b) => localizedBox(b, packet) && matchesAny(b.text.trim(), spec.patterns)
    && !/取消|继续游戏|购买|付费|删除|未解锁|已领取|不可领取/.test(b.text)
    && b.bounds.width > 0 && b.bounds.height > 0 && b.bounds.width < packet.width * .8
    && containsPoint(spec.roi ?? FULL_FRAME, boxCenter(b), packet));
  if (candidates.length !== 1) return null;
  return boxCenter(candidates[0]);
}

// 动作后以时间、帧号和异常状态三重检查新帧。恢复分支也不接受刚才用于提交的图像。
export async function tapAndRead(runtime, packet, point, delay = 450) {
  if (!point || !containsPoint(FULL_FRAME, point, packet)
    || (!point.normalized && (point.x >= packet.width || point.y >= packet.height))) throw new Error('invalid-input-point');
  await runtime.driver.tapPoint(point, packet);
  const minCapturedAt = runtime.now() + delay;
  if (delay > 0) await runtime.sleep(delay);
  const fresh = await runtime.vision.captureFresh({ minCapturedAt });
  if (fresh === packet || (fresh.frameSeq != null && fresh.frameSeq <= packet.frameSeq)
    || (fresh.capturedAt != null && fresh.capturedAt < minCapturedAt)) throw new Error('stale-after-input');
  if (fresh.anomaly !== 'none') throw new Error('frame-anomaly:' + fresh.anomaly);
  return fresh;
}
