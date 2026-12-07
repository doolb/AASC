import { extname } from 'node:path';
import bmp from 'bmp-js';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

const asBuffer = (value) => {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new Error('image buffer must be a Buffer or Uint8Array');
};

/** 按素材扩展名解码为识别器共用的 RGBA 数据。 */
export const decodeImage = (buffer, filePath = 'image.png') => {
  const extension = extname(filePath).toLowerCase();
  const bytes = asBuffer(buffer);
  try {
    if (extension === '.png') {
      const image = PNG.sync.read(bytes);
      return { width: image.width, height: image.height, data: image.data };
    }
    if (extension === '.bmp') {
      const image = bmp.decode(bytes);
      return { width: image.width, height: image.height, data: image.data };
    }
    if (extension === '.jpg' || extension === '.jpeg') {
      const image = jpeg.decode(bytes);
      return { width: image.width, height: image.height, data: image.data };
    }
  } catch (error) {
    throw new Error(`failed to decode image ${filePath}`, { cause: error });
  }
  throw new Error(`unsupported image extension: ${extension || '(none)'}`);
};

/** 远端抓屏和回放使用画面内容判断编码，避免临时文件名影响识别。 */
export const decodeCapturedImage = (buffer) => {
  const bytes = asBuffer(buffer);
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  return decodeImage(bytes, isJpeg ? 'frame.jpg' : 'frame.png');
};
