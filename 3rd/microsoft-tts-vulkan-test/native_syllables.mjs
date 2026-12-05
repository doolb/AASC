/** 原 CSyllableSeg 的有界移植；首辅音表和音素属性读取现有授权语言包。 */
import { loadLanguageResource } from './language_resources.mjs';
import { parseNativePhoneDefinitions } from './native_lexicon.mjs';

const invalid = () => new Error('原音节化资源格式无效');
const TYPE = '0d77f6784862384b9d11c099efd046b1';
const INSTANCE = '390db47a268f0544968c2a84ea60879a';

export function loadNativeSyllables(modelDirectory, language = 'EnUS') {
  if (!['EnUS', 'ZhCN'].includes(language)) throw invalid();
  const filename = `MSTTSLoc${language}.dat`;
  const bytes = loadLanguageResource(modelDirectory, filename, TYPE, INSTANCE, 65536);
  if (!bytes) return null;
  const definitions = loadLanguageResource(modelDirectory, filename, '4b58a5296f5a4d4dbc817b524468fe8c', '641b3f15ac812e4c8eab132a1aef81c3', 65536);
  if (!definitions) throw invalid();
  return parseNativeSyllables(bytes, definitions, language);
}

export function parseNativeSyllables(bytes, definitions, language = 'EnUS') {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4 || !['EnUS', 'ZhCN'].includes(language)) throw invalid();
  const count = bytes.readUInt32LE(0);
  if (count > 4096 || bytes.length !== 4 + count * 8) throw invalid();
  const names = parseNativePhoneDefinitions(definitions), byName = new Map([...names].map(([id, name]) => [name.toUpperCase(), id]));
  const flags = new Map();
  for (let index = 0; index < names.size; index += 1) {
    flags.set(definitions.readUInt16LE(8 + index * 52), definitions.readUInt32LE(8 + index * 52 + 48));
  }
  const delimiter = byName.get('-');
  if (!delimiter || !(flags.get(delimiter) & 0x40000000)) throw invalid();
  const prefixes = new Set();
  for (let row = 0; row < count; row += 1) {
    const prefix = [];
    let ended = false;
    for (let column = 0; column < 4; column += 1) {
      const code = bytes.readUInt16LE(4 + row * 8 + column * 2);
      if (!code) { ended = true; continue; }
      if (ended || !names.has(code)) throw invalid();
      prefix.push(code); prefixes.add(prefix.join(','));
    }
    if (!prefix.length) throw invalid();
  }
  const splitIds = (input) => {
    if (!Array.isArray(input) || input.length < 1 || input.length > 1536 || input.some((code) => !Number.isInteger(code) || !names.has(code))) throw new Error('音节化输入无效');
    let remaining = input.reduce((total, code) => total + Number(Boolean(flags.get(code) & 1)), 0);
    const result = input.filter((code) => !(flags.get(code) & 0x40000000));
    for (let index = result.length - 1; index > 0; index -= 1) {
      if (!(flags.get(result[index]) & 1)) continue;
      if (language === 'ZhCN') {
        index -= 1; remaining -= 1;
        if (index < 0 || remaining < 1 || !(flags.get(result[index]) & 1)) break;
      }
      let boundary = index;
      while (boundary > 0 && index - boundary < 4 && prefixes.has(result.slice(boundary - 1, index).join(','))) boundary -= 1;
      if (boundary > 0 && remaining > 1) result.splice(boundary, 0, delimiter);
      remaining -= 1;
      index = boundary;
    }
    return result;
  };
  // 原始LTS阶段只转换标签，不能提前插入属于后续整词音节化的边界。
  const encodeIds=(input)=>{
      if (!Array.isArray(input) || !input.length || input.length > 1536) throw new Error('音节化输入无效');
      const ids = input.flatMap((name) => {
        if (typeof name !== 'string' || name.length > 32) throw new Error('音节化音素无效');
        const key = name.toUpperCase();
        if (byName.has(key)) return [byName.get(key)];
        const match = /^([A-Z]+)([12])$/u.exec(key);
        if (!match || !byName.has(match[1]) || !byName.has(match[2]) || !(flags.get(byName.get(match[1])) & 1)) throw new Error('音节化音素未映射');
        return [byName.get(match[1]), byName.get(match[2])];
      });
      return ids;
  };
  // 原19cd54逐组验证已有音节；任一组失效才整词重切，不能逐组重切或无条件移动边界。
  const isComplete=(input)=>{
    if(!Array.isArray(input)||!input.length||input.length>1536||input.some(code=>!Number.isInteger(code)||!names.has(code)))throw new Error('音节补全输入无效');
    let count=0,vowels=0,consonants=0,special=0;
    const valid=()=>count>0&&(vowels>0?vowels<(language==='ZhCN'?3:2):special>0&&consonants!==1);
    for(const code of input){
      const value=flags.get(code);
      if(value&0x40000000){if(!valid())return false;count=0;vowels=0;consonants=0;special=0;continue;}
      count++;vowels+=Number(Boolean(value&1));consonants+=Number(Boolean(value&2));special+=Number(Boolean(value&4));
    }
    return valid();
  };
  const completeIds=(input)=>isComplete(input)?[...input]:splitIds(input);
  return Object.freeze({
    splitIds,encodeIds,isComplete,completeIds,
    /** LTS 把重音附在元音标签后，先还原为原音素编号，分音节后保留独立重音标记。 */
    syllabify(input) {return splitIds(encodeIds(input)).map((code) => names.get(code));}
  });
}
