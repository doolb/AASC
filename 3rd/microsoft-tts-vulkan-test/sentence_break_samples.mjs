/** 仅含人工字符串的原句子扫描测试集合，不含模型或参考输出。 */
export function buildSentenceBreakSamples(){
  const chars=['甲','乙','。','！','？','，',' ','\u200b','\n','A','1','"'],samples=[''];
  for(const a of chars){samples.push(a);for(const b of chars){samples.push(a+b);for(const c of chars)samples.push(a+b+c);}}
  samples.push('你好！世界。','他说：“你好！”再见。','Dr. Smith.','ABC 123.45!','甲！ 乙','😀你好。',' '.repeat(120)+'甲。',' '.repeat(499),' '.repeat(498)+'甲','甲'.repeat(499),':)',':-)',':(', ';-)', '8-)', '>:) ', '}:(', ':D!', '://abc', ':12', ':\\a', ':)) end', 'hello :) there','你好:) 再见','今天:D 好','甲:\\乙','我笑:)) 再见','你好:)，再见。','他说:D！','欢迎:)《西游记》。','你好:)１！','你好:DＡ甲。','甲:Ｄ！');
  for(let code=0x4e00;code<=0x9fa5;code++)samples.push(String.fromCharCode(code));
  const ascii='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  for(const first of ascii){samples.push(first);for(const second of ascii)samples.push(first+second);}
  return samples;
}

export function encodeSentenceBreakSamples(samples=buildSentenceBreakSamples()){
  const encoded=samples.map((text)=>text?Array.from({length:text.length},(_,i)=>text.charCodeAt(i).toString(16).padStart(4,'0')).join(''):'-');
  return `${samples.length}\n${encoded.join('\n')}\n`;
}
