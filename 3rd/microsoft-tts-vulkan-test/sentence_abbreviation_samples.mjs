/** 缩写人工对照输入共享生成器；不读取模型、DLL或捕获数据。 */
export function buildSentenceAbbreviationSamples(){
 const words=['','A.','B.c.','B.a.','U.S.A.','12.34A.B.','ǅ.B.','É.B.','B.ā.'],alphabet='ABab01.';
 let level=[''];for(let length=1;length<=5;length++){level=level.flatMap(prefix=>[...alphabet].map(unit=>prefix+unit));words.push(...level);}
 for(let code=1;code<=65535;code++){const unit=String.fromCharCode(code);words.push(`B.${unit}.`,`${unit}.A.`);}
 for(const length of [126,127,128,129,200,496])words.push('1'.repeat(length)+'A.B.');
 return words;
}
export function encodeSentenceAbbreviationSamples(words,{header=true}={}){
 if(!Array.isArray(words)||!words.length||words.length>200000)throw new Error('缩写人工输入数量无效');
 const lines=words.map(text=>{
  if(typeof text!=='string'||text.length>500||text.includes('\0'))throw new Error('缩写人工输入无效');
  return text?Array.from({length:text.length},(_,index)=>text.charCodeAt(index).toString(16).padStart(4,'0')).join(''):'-';
 });
 return (header?`${words.length}\n`:'')+lines.join('\n')+'\n';
}
