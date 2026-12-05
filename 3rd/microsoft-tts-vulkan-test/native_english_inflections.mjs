/** 原 S/D 音素追加及末音素查找，只读取本机音素定义。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';
const invalid = () => new Error('原英语特殊追加输入或资源无效');
export function createNativeEnglishInflections(names, inputFlags) {
  if (!(names instanceof Map) || !(inputFlags instanceof Map) || !names.size || names.size > 1024) throw invalid();
  const flags = new Map(inputFlags), byName = new Map();
  for (const [id, name] of names) {
    if (!Number.isInteger(id) || id < 1 || id > 65535 || typeof name !== 'string' || !name || byName.has(name.toUpperCase()) ||
        !Number.isInteger(flags.get(id)) || flags.get(id) < 0 || flags.get(id) > 0xffffffff) throw invalid();
    byName.set(name.toUpperCase(), id);
  }
  const id = (name) => { const value = byName.get(name); if (!value) throw invalid(); return value; };
  const encode = (...sequence) => sequence.map((name) => String.fromCharCode(id(name))).join('');
  const delimiters = new Set(['-', '&', '-SIL-'].map(id));
  const s = id('S'), z = id('Z'), r = id('R'), d = id('D'), t = id('T');
  const dExceptions = new Set(['Z','R','V','W','DH','JH'].map(id));
  const endings = { s: encode('S'), z: encode('Z'), axz: encode('AX','Z'), d: encode('D'), t: encode('T'), ihd: encode('IH','D') };
  const valid = (phones) => {
    if (typeof phones !== 'string' || phones.length > 512) throw invalid();
    for (let i = 0; i < phones.length; i++) if (!flags.has(phones.charCodeAt(i))) throw invalid();
  };
  const lastUnchecked = (phones) => {
    for (let i = phones.length - 1; i >= 0; i--) {
      const code = phones.charCodeAt(i);
      if (!(flags.get(code) & 0x70000000) && !delimiters.has(code)) return code;
    }
    return 0;
  };
  return Object.freeze({
    last(phones) { valid(phones); return lastUnchecked(phones); },
    replaceFinalWithS(phones) { valid(phones); if (!phones.length) throw invalid(); return phones.slice(0,-1) + String.fromCharCode(s); },
    append(phones, kind) {
      valid(phones); if (!['S','D'].includes(kind)) throw invalid();
      if (!phones.length || phones.length >= 384) return { status: 0x80070057, phones };
      const last = lastUnchecked(phones), properties = flags.get(last) || 0; let suffix;
      if (kind === 'S') {
        suffix = last === r ? endings.z : properties & 0x8000 || last === s || last === z ? endings.axz : (properties & 0xa) === 2 ? endings.s : endings.z;
      } else {
        suffix = last === t || last === d ? endings.ihd : properties & 8 || dExceptions.has(last) ? endings.d : endings.t;
      }
      return { status: 0, phones: phones.length + suffix.length < 384 ? phones + suffix : phones };
    }
  });
}
export function loadNativeEnglishInflections(directory) {
  const bytes = loadLanguageResource(directory, 'MSTTSLocEnUS.dat', '4b58a5296f5a4d4dbc817b524468fe8c', '641b3f15ac812e4c8eab132a1aef81c3', 65536);
  if (!bytes) return null; const names = parseNativePhoneDefinitions(bytes), flags = new Map();
  for (let i = 0; i < names.size; i++) flags.set(bytes.readUInt16LE(8 + i * 52), bytes.readUInt32LE(8 + i * 52 + 48));
  return createNativeEnglishInflections(names, flags);
}
