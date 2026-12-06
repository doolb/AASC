/** 外层句界专项：人工组合、全BMP和容量边界，不读取参考数据。 */
export function buildSentenceScannerSamples(){
 const samples=[''],alphabet="Aa1 .'-()\"!?";let tails=[''];
 for(let length=1;length<=4;length++){
  tails=tails.flatMap(prefix=>[...alphabet].map(unit=>prefix+unit));
  for(const text of tails)samples.push(text,'甲。'+text,'A '+text);
 }
 for(let code=1;code<=65535;code++){const unit=String.fromCharCode(code);samples.push(`${unit} . A`,`甲！${unit}`);}
 for(const text of ['Hello world. Next one.','Dr. Smith. Next.','U.S.A. Today.','e.g. This is it.','No. 12 is here.','P.S. More.','abc(s) ends. Next.',"Don't stop. Continue.",'他说：“你好！”再见。','“甲。乙”。丙。','（甲。）乙。','《甲！》乙。','1. hello. Next.','I. hello. Next.','甲：乙。丙。','甲；乙。丙。','Hello... Next.','Hello! Next? End.','Hello. next. End.','a\n\nb','a\r\nb','甲！ ”乙。','甲！ "乙。'])samples.push(text);
 for(const length of [127,128,499,500,501,510,999,1000])for(const pattern of ['A','甲',' ','\t','(A)','A ','甲。']){
  const word=pattern.repeat(Math.ceil(length/pattern.length)).slice(0,length);samples.push(word,word+' B.');
 }
 samples.push('('.repeat(49)+'甲。','('.repeat(50)+'甲。','('.repeat(51)+'甲。','a'.repeat(498)+'😀甲',' '.repeat(500)+'甲','A'.repeat(499)+'。乙','甲。'+ ' '.repeat(501)+'乙');
 const pairs=[['(',')'],['[',']'],['{','}'],['《','》'],['〈','〉'],['「','」'],['『','』'],['【','】'],['（','）'],['［','］'],['｛','｝'],['｢','｣'],['‘','’'],['“','”'],['"','"'],["'","'"]];
 for(const [open,close] of pairs)for(let depth=0;depth<=51;depth++)for(const text of ['甲。乙','A. B',"a'b.cd"])for(const tail of ['', ' 甲', ' a', ' A', ' 1', '。尾'])samples.push(open.repeat(depth)+text+close.repeat(depth)+tail);
 samples.push('Hello... ¡World','Hello... ¿Next?','a... ¡A','a... ¿a','... ¡A','... ¿a','. ¡A','. ¿a','a… ¡Next','a; b... ¡Next','a... ¡Next. More.','甲……¿乙。');
 return samples;
}
