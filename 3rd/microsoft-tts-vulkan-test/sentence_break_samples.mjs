/** 仅含人工字符串的原句子扫描测试集合，不含模型或参考输出。 */
export function buildSentenceBreakSamples(){
  const chars=['甲','乙','。','！','？','，',' ','\u200b','\n','A','1','"'],samples=[''];
  for(const a of chars){samples.push(a);for(const b of chars){samples.push(a+b);for(const c of chars)samples.push(a+b+c);}}
  samples.push('你好！世界。','他说：“你好！”再见。','Dr. Smith.','ABC 123.45!','甲！ 乙','😀你好。',' '.repeat(120)+'甲。',' '.repeat(499),' '.repeat(498)+'甲','甲'.repeat(499),':)',':-)',':(', ';-)', '8-)', '>:) ', '}:(', ':D!', '://abc', ':12', ':\\a', ':)) end', 'hello :) there','你好:) 再见','今天:D 好','甲:\\乙','我笑:)) 再见','你好:)，再见。','他说:D！','欢迎:)《西游记》。','你好:)１！','你好:DＡ甲。','甲:Ｄ！');
  for(let code=0x4e00;code<=0x9fa5;code++)samples.push(String.fromCharCode(code));
  const ascii='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  for(const first of ascii){samples.push(first);for(const second of ascii)samples.push(first+second);}
  for(let length=1;length<=499;length++)for(let pattern=0;pattern<6;pattern++){
    let seed=length*97+pattern,text='';
    for(let i=0;i<length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      text+=pattern===0?'A':pattern===1?'a':pattern===2?'1':pattern===3?(i%2?'a':'1'):pattern===4?ascii[i%62]:ascii[seed%62];
    }
    samples.push(text);
  }
  for(const first of ascii)for(const second of ascii)for(const tail of [' A','\t','\n'])samples.push(first+second+tail);
  for(const prefix of ['', 'a', '12'])for(const spaces of [' ', '\t', '  ', ' \t', '\t ', '\t\t'])for(const suffix of ['', 'a', '\n', '\nA'])samples.push(prefix+spaces+suffix);
  for(const first of ascii)for(const second of ascii){samples.push('A '+first+second);samples.push('A '+first+second+' Z');}
  for(let code=0x4e00;code<=0x9fa5;code++)samples.push(String.fromCharCode(code)+'甲');
  for(let length=1;length<=499;length++)for(let pattern=0;pattern<6;pattern++){
    let text='';for(let i=0;i<length;i++)text+=String.fromCharCode(pattern===0?0x7532:pattern===1?(i%2?0x4e59:0x7532):pattern===2?(i%2?65:0x7532):pattern===3?(i%2?49:0x7532):pattern===4?(i%3===0?0x7532:i%3===1?65:49):0x4e00+(i*131)%20902);
    samples.push(text);
  }
  for(let code=0x4e00;code<=0x9fa5;code+=83){samples.push(String.fromCharCode(code)+'A');samples.push('A'+String.fromCharCode(code));}
  for(let code=0x4e00;code<=0x9fa5;code++)samples.push(String.fromCharCode(code)+'。');
  for(let length=1;length<=100;length++)for(let pattern=0;pattern<4;pattern++)for(const tail of ['。','！','？','，',' ','\n','.',',','!']){
    let word='';for(let i=0;i<length;i++)word+=String.fromCharCode(pattern===0?0x7532:pattern===1?(i%2?0x4e59:0x7532):pattern===2?(i%2?65:0x7532):(i%2?49:0x7532));
    samples.push(word+tail);
  }
  const contexts=['。甲乙','！ABC','，123',' 乙甲','\nABC','!甲'];
  for(let code=0x4e00;code<=0x9fa5;code+=83)for(const tail of contexts)samples.push(String.fromCharCode(code)+tail);
  for(let length=1;length<=50;length++)for(let pattern=0;pattern<4;pattern++)for(const tail of contexts){
    let word='';for(let i=0;i<length;i++)word+=String.fromCharCode(pattern===0?0x7532:pattern===1?(i%2?0x4e59:0x7532):pattern===2?(i%2?65:0x7532):(i%2?49:0x7532));
    samples.push(word+tail);
  }
  for(let code=0x4e00;code<=0x9fa5;code++)samples.push('甲 '+String.fromCharCode(code));
  for(const text of ['甲  乙','甲\t乙','甲A 乙1','甲 乙 A','甲 乙1 甲'])samples.push(text);
  for(let code=0x4e00;code<=0x9fa5;code++)samples.push('甲。'+String.fromCharCode(code));
  for(const char of ascii)samples.push('甲！'+char);
  for(let length=1;length<=100;length++)for(let pattern=0;pattern<4;pattern++)for(const tail of ['。乙','！ABC']){
    let word='';for(let i=0;i<length;i++)word+=String.fromCharCode(pattern===0?0x7532:pattern===1?(i%2?0x4e59:0x7532):pattern===2?(i%2?65:0x7532):(i%2?49:0x7532));samples.push(word+tail);
  }
  for(let code=0x4e00;code<=0x9fa5;code++)samples.push('甲。'+String.fromCharCode(code)+'。');
  for(const text of ['你好。世界。','欢迎！大家！','甲。乙！','甲！乙。'])samples.push(text);
  return samples;
}

export function encodeSentenceBreakSamples(samples=buildSentenceBreakSamples()){
  const encoded=samples.map((text)=>text?Array.from({length:text.length},(_,i)=>text.charCodeAt(i).toString(16).padStart(4,'0')).join(''):'-');
  return `${samples.length}\n${encoded.join('\n')}\n`;
}
