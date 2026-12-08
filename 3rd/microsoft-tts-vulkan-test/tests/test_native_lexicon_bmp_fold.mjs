import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {foldNativeLexiconWord,parseNativeLexicon} from '../native_lexicon.mjs';

// 固定原0x053f30全BMP隔离探针（/tmp/probe_053f30_bmp.out）的1,111对非恒等映射。
// 每对为两个小端uint16；仅压缩NLS码元映射，不包含词条、语言包或授权数据。
// 已独立重放原DLL 0x075150/0x44c260两级表，1,111项与探针完全一致。
const probe=inflateRawSync(Buffer.from([
  'Dc1jAB1HFwDQuTN3YrxkY9zJSza+G9u2zTa2bdu2sZNkY9u2bbtt0vZLUuzXH+f3KS1aijKilSgrWotyoo0oL9qKCqKdqCjai0qi',
  'g6gsOooqopOoKjqLaqKLqC66ihqim6gpuotaooeoLXqKOqKXqCt6i3qij6gv+ooGop9oKPqLRmKAaCwGiiZikDgqnopj4pk4Lp6L',
  'E+KFOCleilPilTgtXosz4o04K96Kc+KdOC/eiwvig7goPopL4pO4LD6LK+IXcVX8Kq6J38R18UXcEF/FTfG7uCX+ELfFn+Ku+Cbu',
  'ie/ivvghHoi/xEPxt3gk/hGPxb9CAIAEBQgaYkBMiAWxIQ7EhXgQHxJAQohAIkgMDiSBpJAMkkMKSAmpIDWkgbRAYCAdRCE9ZAAX',
  'MkImyAxZICtkg+zA4EEOyAm5oKPIA3khH+SHAlAQCkMRKArFoDiUgJJQCkpDGSgL5aA8VICKUAmqQFWoBtWhBtSEWlAb6kBdqAf1',
  'oQE0hEbQGJpAU2gGzeEn+BlaQEtoBa2hDbSFdtAeOkBH6ASdoQt0hW7QHXpAT+gFvaEP9IV+0B8GQCgGwiAYDENgKAyDkVBXjoLR',
  'MAbGwjioJ8fDBJgIDeQkaCgnwxSYBo9gOjSWM6CpnAmzYDa0kHOgtZwHHeV86CAXwEJYAt3lUugll0NfuQJWwipYDWtgLfgwQlpY',
  'B+thtNwIm2AzTJBbYCtsg0lyO0yWO2An7ILdsAdmyb2wDw7CITgJp+HUf87AOTj7n/NwES785xJchitwFa7BdbgBN+EW3IY7cBfu',
  'wX14AA/hMTyBp/AMnsMLeAmv4DW8gbfwDt7DB/gIn+Az/AK/wVf48p/f4Q/4E+bC/+AIfIPv8AP+gr/hH/gXQhASpJRKotQyhowp',
  'Y8nYMo6MK+PJ+DKBTCgjMpFMLB2ZRCaVyWRymUKmlKlkaplGppUkjUwnl0F6mUG6MqPMJDPLLDKrzCazS5aezCFzylwyt8wj88oi',
  'si0XlcVkcbkISsh2XFqWkWXlCCgnJ8rycoqsICvKSrKyrCKrymqyuqwha8oeqqfqpXqrfqq/Gq6+qnFqo5qgNqmJarOapLaoKeqi',
  'mqYuqenqspqptqlZaruarXaoOWqnmqt2qXlqt5qv9qgFaq9aqPapRWq/WqwOqCXqoFqqDqll6rBaro6oFeqoWqmOqdXqhFqjTqq1',
  '6pTy1Wll1Rm1Tp1V69U5tUGdV4G6oK6oO+quuqfuqwfqoXqkHqsn6ql6pp6rF+qleqVeqzfqrXqn3qsP6qP6pD6rX9Tv//3/U9/U',
  'd/VF/VB/qX/UYPWvGqJCNVQJrIWAtVFiHVRYFxHrocb6GAMbYExsiLGwEcbGxhgHm2BcbIrxsBnGx+aYAH/ChPgzRjAXJsLcmBjz',
  'oIN5MQnmw6SYH5NhAUyOBTEFFsKUWBhTYRFMjUUxDRbDtFgcCUugwZKYDkthFEtjeiyDGbAsulgOM2J5zIQVMDNWxCxYCbNiZcyG',
  'VTA7VkXGauhhdcyBNTAn1sQW2BJbYWtsg22xHbbHDtgRO2Fn7IJdsRt2xx7YE3thb+yDfbEf9scBOBAH4WAcgkNxGA7HETgSJ+Fk',
  'nIJTcRpOxxk4E2fhbJyDc3EezscFuBAX4WJcgktxGS7HFbgSV+FqXINr0UeL63A9bsAAN+Im3IxbcCtuw+24A3fiLtyNe3Av7sP9',
  'eAAP4iE8jEfwKF7BY3gcT+BJPIWn8QyexXN4Hi/gRbyEl/EqXsPreANv4i28jXfwLt7D+/gAH+IjfIxP8Ck+w+f4Al/iK3yNb/At',
  'vsP3+AE/4if8jL/gr/gbfsGv+Dv+gX/i//Abfscf+Bf+jf/gvxii0KClVhq11jF0TB1Lx9ZxdFwdT8fXCXRCHdGJdGLt6CQ6qU6m',
  'k+sUOqVOpVPrNDqtJm10Oh3V6XUG7eqMOpPOrLPorDqbzq5ZezqHzqlz65Y6j26l8+rWOp9uo/PrtrqAbqcL6va6kO6gC+uOuoju',
  'pIvqzrqY7qKL6666hO6mS+ruupTuoUvrnrqM7qXL6t66nO6jy+u+uoLupyvq/rqSHqAr64G6ih6kq+rBupoeoqvrobqGHqZr6uG6',
  'lh6ha+uRuo4epevq0bqeHqPr67G6gR6nV0SEtzIC3qqI9FZHlLcmgt7aiPb8SAzPRmJ66yKxvPWR2N6GSBwviMT1NkbieZsi8b3N',
  'kQTelkhCb2sk4m2LJPK2RxJ7OyKOtzOSxNsVSertjiTz9kSSe3sjKbx9kZTe/kgq70AktXcwksY7FEnrHY6QdyRivKORdN6xSNQ7',
  'HknvnYhk8E5GXO9UJKN3JpLZuxTxvBVOj2Cl0zNY5fQKVju9gzVOn2Ct0zfwnX6BdfoH65wBwXpnYLDBGRQEzuBgozMk2OQMDTY7',
  'w4ItzvBgqzMi2OaMDLY7o4IdzuhgpzMm2OWMDXY744I9zvhgrzMh2OdMDPY7k4IDzuTgoDMlOORMDQ4704IjzvTgqDMjOObMDI47',
  's4ITzuzgpDMnOOXMDU4784IzzvzgrLMgOOcsDM47i4ILzuLgorMkuOQsDS47y4IrzvLgqrMiuOasDK47q4IbzurgprMmuOWsDW47',
  'fnDHscFdZ11wz1kf3Hc2BA+cIHjobAweOZuCx87m4ImzJXjqbA2eOduC58724IWzI3jp7AxeObuC187u4I2zJ3jr7A3eOfuC987+',
  '4INzIPjoHAw+OYeCz87h4BfnSPCr8835zfnufHF+OF+dv5zfnb+dP5x/HEFAkhQhaYpBMSkWxaY4FJfiUXxKQAkpQokoMTmUhJJS',
  'MkpOKSglpaLUlIbSEpGhdBSl9JSBXMpImSgzZaGslI2yE5NHOSgn5aLclIfyUj7KTwWoIBWiwlSEilIxKk4lqCSVotJUhspSOSpP',
  'FagiVaLKVIWqUjWqTjWoJtWi2lSH6lI9qk8NqCE1osbUhJpSM2pOP9HP1IJaUitqTW2oLbWj9tSBOlIn6kxdqCt1o+7Ug3pSL+pN',
  'fagv9aP+NIAG0iAaTENoKA2j4TSCRtIoGk1jaCyNo/E0gSbSJJpMU2gqTaPpNINm0iyaTXNoLi2jJ2IFraRVtJrW0FryydI6Wk8b',
  'KKCNtIk20xbaSttoO+2gnbSLdtMe2kv7aD8doIN0iA7TETpKx+g4naCTdIpO0xk6S+foPF2gi3SJLtMVukrX6DrdoJt0i27THbpL',
  '9+g+PaCH9Ige0xN6Ss/oOb2gl/SKXtMbekvv6D19oI/0iT7TL/Qr/UZf6Cv9Tn/Qn/Q/+kbf6Qf9RX/TP/QvhRTLCBPbgIljpIlr',
  'lIln0MQ32iQwMUxCE9OkMBGT0iQyqUxik9o4Jo1JYtKapCaLSWeymqjJZtKb7CaDYeMaz2Q0OUwmk9NkNoVMLlPY5DZFTB5T1OQ1',
  'xUw+U9zkNyVMAVPSFDSVTClT2ZQ2VUwZU9WUNdVMOVPdlDeNTW3T1NQ1zU1987NpaDqYFqajaWk6mVams2ltupg2pqtpa7qZdqa7',
  'aW8mmBFmohlpJplRZrIZbaaYMWaqGWummXFmuhlvFpgZZqGZaRaZWWaxmW2WmDlmqZlrlpl5ZrmZb9aZFWa9WWk2mFUmMKvNRrPG',
  'bDJrzWbjmy3Gmr1mq9lntpn9poc5YHqag2aHOWt6mXOmtzlv+pgLpq+5aE6Yu+aquWeumfumn3lg+pu35ql5Z56Z92aQ+WAGm4/m',
  'lflmBpjvZqD5YYaYv8xQ87f5ajJFz6ls0c4ie/SVyBOtEW0R7RFtGe0ZbRXtFW0d7R1tE+0TbRvtG20X7RdtH+0f7RAdEO0YHRjt',
  'FB0U7RwdHO0SHRLtGh0a7RYdFu0eHR4dHR0T3e1edfe419y97nV3n3vD3e/edA+4t9yD7m33kHvHPezedY+499yj7n33mPvAPe4+',
  'dE+4j9yT7mP3lPvEPe0+dc+4z9yz7nP3nPvCPe++dC+4r9yL7mv3kvvGvey+da+471zBuRg4N0vOw4rzMnI+1pyfY3ABjskFORYX',
  '4thcmONwEY7LRTkeF+P4XJwTcAlOyCU5wqU4EZfmxFyGHS7LSbgcJ+XynIwrcHKuyCm4EqfkypyKq3BqrsppuBqn5epMXIMN1+R0',
  'XIujXJvTcx3OwHXZ5XqcketzJm7AmbkhZ+FGnJUbczZuwtm5KTM3Y4+bcw7+iVtwS27FnWVrHpq2DQ+V7bkDd+RO3Jm7cFeuLbtx',
  'T9mda8keXEf24t7cl/vxMC4ph3MpOYJH8igezWN4LI/j8TyBJ/IknsxTeCpP4+k8g2fyLJ7Nc3guz+P5vIAX8iJezEt4KS/j5byC',
  'V/IqXs1reC37bHkdr+cNHPBG3sSbeQtv5W28nXfwTt7Fu3kP7+V9vJ8P8EE+xIf5CB/lY3ycT/BJPsWn+Qyf5XN8ni/wRb7El/kK',
  'X+VrfJ1v8E2+xbf5Dt/le3yfH/BDfsSP+Qk/5Wf8nF/wB/7In/gzf+GvXMov7Zfxy/rl/PJ+Bb+iX8mv7Ffxq/rV/Op+Db+mX8uv',
  '7dfx6/r1/Pp+A7+h38hv7Dfxm/rN/Ob+T/7Pfgu/pd/Kb+238dv67fz2fge/o9/J7+x38bv6I/yR/ih/tD/GH+uP88f7E/yJ/iR/',
  'sj/Fn+pP86f7M/yZ/ix/tj/Hn+vP8+f7C/yF/iJ/sZ/eZrCuzWgz2cw2i81qs9nslq1nc9icNo/Na/PZ/LaALWgL2cK2iC1qi9ni',
  'toQtaUvZ0raMLWvL2fK2gq1oK9nKtoqtaqvZ6raGrWlr2dq2jq1r69n6toFtaBvZxraJbWqb2eb2J/uzbWFb2la2tW1j29p2tr3t',
  'YDvaTraz7WK72m62ux1oB9nBdogdagemHWaH2xF2pB1lR9sxdqwdZ8fbyXaKnWrbyhl2pp1lZ9t5dr5dYBfaRXaxXWKX2mV2uV1h',
  'V9pVdrVdY9da31q7zq63G2w7GdhmcqNtKTfZLnKz7SS32mVymx0vt9ulcoetG+y0u+xuu8dGw9Jh+rBMmCEsG7phuTBjWD7MFFYI',
  'M4cVwyxhpTBrWDnMFlYJs4dVQw6rhV5YPcwR1ghzhjXDXGGtMHdYO8wT1gnzhnXDfGG9MH9YPywQNggLhg3DQmGjsHDYOCwSNgn/',
  'Dw==',
].join(''),'base64'));
const mappings=new Map();
for(let at=0;at<probe.length;at+=4)mappings.set(probe.readUInt16LE(at),probe.readUInt16LE(at+2));
const preserved=[0x1c89,...Array.from({length:43},(_,index)=>0x1c90+index),0x1cbd,0x1cbe,0x1cbf,0x2c2f,
  0xa7b8,0xa7ba,0xa7bc,0xa7be,0xa7c0,0xa7c2,0xa7c4,0xa7c5,0xa7c6,0xa7c7,0xa7c9,0xa7cb,
  0xa7cc,0xa7ce,0xa7d0,0xa7d2,0xa7d4,0xa7d6,0xa7d8,0xa7da,0xa7dc,0xa7f5];
const differences=[0x0130,...preserved];

test('原NLS全65,535个非零BMP码元逐项零差异，固定探针摘要及1,111项映射',()=>{
  assert.equal(mappings.size,1111);
  const expectedBytes=Buffer.alloc(65535*2);
  let nativeChanges=0;
  for(let code=1;code<=65535;code++){
    const expected=mappings.get(code)??code,input=String.fromCharCode(code),actual=foldNativeLexiconWord(input);
    assert.equal(actual.length,1);
    assert.equal(actual.charCodeAt(0),expected,`U+${code.toString(16).padStart(4,'0')}`);
    nativeChanges+=Number(expected!==code);
    expectedBytes.writeUInt16LE(expected,(code-1)*2);
  }
  assert.equal(nativeChanges,1111);
  assert.equal(createHash('sha256').update(expectedBytes).digest('hex'),'a3ad054d399b25e5e42c88b7f5ac260fa153b682ac8d864a98e149551f3eb9ed');
});

test('71处历史JS差异：U+0130单码元i，其余70处新Unicode大写码元保持原值',()=>{
  assert.equal(differences.length,71);assert.equal(new Set(differences).size,71);
  for(const code of differences){
    const input=String.fromCharCode(code),expected=String.fromCharCode(code===0x0130?0x69:code);
    assert.equal(foldNativeLexiconWord(input),expected);
    assert.equal(mappings.get(code)??code,expected.charCodeAt(0));
  }
  const input=differences.map(code=>String.fromCharCode(code)).join('');
  assert.equal(foldNativeLexiconWord(input),'i'+input.slice(1));
});

test('词典折叠保持UTF-16、代理码元及sigma逐码元语义，普通拉丁/希腊/全角仍转换',()=>{
  assert.equal(foldNativeLexiconWord('İABC ÉΣ ΟΣ ＡＺ'),'iabc éσ οσ ａｚ');
  assert.equal(foldNativeLexiconWord('𐐀𞤀\ud800\udfff'),'𐐀𞤀\ud800\udfff');
  assert.equal(foldNativeLexiconWord(''),'');assert.equal(foldNativeLexiconWord('\0'),'\0');
  assert.throws(()=>foldNativeLexiconWord(null),/无效/u);
});

// 单码元人工词典：哈希槽用探针的期望折叠值定位，Huffman保存原词面。
// 同时检验哈希前及解码后比较的折叠，防止只修导出函数而遗漏lookup。
function lexiconFixture(storedCode,foldedCode){
  const bytes=Buffer.alloc(0xa8+28*4+4);
  Buffer.from('b3884aeedc2938408c6c6aab8ba3724c','hex').copy(bytes);
  bytes.writeUInt32LE(0x409,0x20);bytes.writeUInt32LE(bytes.length,0x24);
  bytes.writeUInt32LE(0xa4,0x3c);bytes.writeUInt32LE(2,0x40);bytes.writeUInt32LE(8,0x44);
  bytes.fill(255,0xa4,0xa6);bytes[0xa4+(Math.imul(foldedCode,65535)>>>0)%2]=0;
  for(const [index,value] of [storedCode,7,1,1].entries()){
    const start=0xa8+index*28;
    bytes.writeUInt32LE(start,0x48+index*8);bytes.writeUInt32LE(28,0x4c+index*8);
    bytes.writeUInt32LE(2,start);bytes.writeUInt32LE(3,start+4);bytes.writeUInt32LE(2,start+8);
    bytes.writeUInt16LE(value,start+14);
    bytes.writeUInt16LE(65535,start+16);bytes.writeUInt16LE(65535,start+20);
    bytes.writeUInt16LE(0,start+24);bytes.writeUInt16LE(1,start+26);
  }
  const stream=bytes.length-4;
  bytes.writeUInt32LE(stream,0x90);bytes.writeUInt32LE(4,0x94);bytes[stream]=0x65;
  return parseNativeLexicon(bytes);
}

test('全部71处差异贯通真实lookup哈希与解码词面比较，较新小写字母不误命中',()=>{
  for(const code of differences){
    const expected=mappings.get(code)??code,lexicon=lexiconFixture(code,expected);
    assert.deepEqual(lexicon.lookup(String.fromCharCode(code)),[{kind:1,value:'\x07'}]);
    assert.deepEqual(lexicon.lookup(String.fromCharCode(expected)),[{kind:1,value:'\x07'}]);
    if(code!==0x0130)assert.equal(lexicon.lookup(String.fromCharCode(code).toLowerCase()),null);
  }
});
