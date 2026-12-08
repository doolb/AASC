/** 请求原子性、真实来源与准入边界；使用虚拟编码器避免测试依赖授权模型。 */
import test from'node:test';import assert from'node:assert/strict';
import{createNativePlainRequestEncoder,splitNativePlainRequest}from'../native_plain_request_encoder.mjs';
import{canPrepareNativePlainRequest}from'../native_plain_request_text.mjs';
import{createNativeSentenceAbbreviation}from'../native_sentence_abbreviation.mjs';
import{nativeWorkerSsmlTextOffset}from'../native_worker_ssml.mjs';
const language={language:2052,mode:0,groupBrackets:true,otherListsAbsent:true,special:{entries:[],alternatives:[]},abbreviation:createNativeSentenceAbbreviation({language:2052,otherListsAbsent:true,unicodeVowel:null})};
const base=nativeWorkerSsmlTextOffset('Microsoft Xiaoxiao (Natural) - Chinese (Simplified, China)',0);
test('原段保留空白与CR到空格转换，跳过LF后仍传真实来源位置',()=>{
 const seen=[],encoder=createNativePlainRequestEncoder({language,encoder:{prepare(text,options){seen.push({text,...options});return{ids:[1,2],speedRatios:[1,1]};}}});
 const result=encoder.prepare('甲！\r\n乙？\t 丙。');
 assert.deepEqual(result.segments.map(({text,start,end})=>({text,start,end})),[{text:'甲！ ',start:0,end:3},{text:'乙？\t ',start:4,end:8},{text:'丙。',start:8,end:10}]);
 assert.deepEqual(seen,[{text:'甲！ ',sourceBase:base},{text:'乙？\t ',sourceBase:base+4},{text:'丙。',sourceBase:base+8}]);
 assert.equal(result.unitSpeed,true);assert.ok(Object.isFrozen(result.segments));
});
test('后段失败或非单位速度拒绝整请求，下一次不继承旧scanner',()=>{
 let calls=0;const encoder=createNativePlainRequestEncoder({language,encoder:{prepare(){if(++calls===2)throw new Error('后段未覆盖');return{ids:[1],speedRatios:[1]};}}});
 assert.throws(()=>encoder.prepare('甲。乙。'),/后段未覆盖/u);
 assert.equal(encoder.prepare('丙。').segments.length,1);
 for(const bad of [{ids:[192],speedRatios:[1]},{ids:[1],speedRatios:[0.5]},{ids:[],speedRatios:[]}])assert.throws(()=>createNativePlainRequestEncoder({language,encoder:{prepare:()=>bad}}).prepare('甲。'));
 const singleOversized=createNativePlainRequestEncoder({language,encoder:{prepare:()=>({ids:Array(4097).fill(1),speedRatios:Array(4097).fill(1)})}});assert.throws(()=>singleOversized.prepare('甲。'));
 const totalAllowed=createNativePlainRequestEncoder({language,encoder:{prepare:()=>({ids:Array(4096).fill(1),speedRatios:Array(4096).fill(1)})}});assert.equal(totalAllowed.prepare('甲。乙。丙。丁。').segments.length,4);
 const totalOversized=createNativePlainRequestEncoder({language,encoder:{prepare:()=>({ids:Array(4096).fill(1),speedRatios:Array(4096).fill(1)})}});assert.throws(()=>totalOversized.prepare('甲。乙。丙。丁。戊。'));
});
test('服务准入保留已验证逐段范围，覆盖重音/连字符/缩写/URL/全角符号/500字单段/超1024字符长文并拒绝超限与非法输入',()=>{
 for(const text of ['甲。乙。','Hello world. Next one.','  甲。\n\n乙。  ','甲！\r\n乙？\t 丙。','今天使用OpenAI 123元。明天去银行。','Hello (beautiful world) today.','甲……乙。','He said "hello".','Dr. Smith bought 12 apples for $3.50.','The café serves tea.','A well-known mother-in-law arrived.','U.S.A. and U.K. joined the U.N.','Visit https://example.com or email test@example.com.','我读了《三体》这本书，【重点】是（黑暗森林）——非常精彩！','今天温度是36.5℃，价格￥100，大约3~5天。','迈克尔·杰克逊和A&B公司，2+3=5，价格€20或£15。','面积10m²，计算2×3÷6，第Ⅱ章和α测试。','请于2026-12-07 09:30拨打400-800-1234，订单号NO.2026001，折扣3/4（约75%）。','他一个人去银行办了点儿事，没想到一不小心把重要的东西弄丢了，实在太不对劲儿了！',"On Dec. 7th, 2026, Mr. O'Connor's state-of-the-art AI/ML system ran at 99.9% uptime (v2.1.0-beta).",'小明问道：“你确定要买《红楼梦》吗？！”\n小红笑了笑——“当然啦……这可是经典中的经典！”','北京市海淀区中关村南大街1号院3栋502室，请乘坐CA1234或G101次列车，时间14:00-16:30。','实验数据：1,234,567.89元，增速-12.5%~+8.3%，比例16:9，速度300km/h，误差±0.01mm。','请访问 http://192.168.1.100:8080/api/v1?id=42&ok=true 或检查 /var/log/app.log 文件。','CEO和CTO在2025—2026年度Q4会议上讨论了Naïve Bayes、C++与Node.js的性能优化。','若x≤10且y≥-5，则（x+y）×2=10；全角数字１２３４５和ＡＢＣ也要正常朗读。','2026年12月7日星期一，中国队以3:2战胜对手，现场观众约5.6万人！','单先生和解女士从安徽六安出发，经浙江台州前往广东番禺拜访曾教授与区医生。','您的验证码是082419，请联系138-0013-8000，车牌京A·88888，股票代码600519或SH000001。','Good morning, everyone! At 8:45 a.m., Prof. Müller announced: "Our Q3 revenue reached €4.2M (up 18.5% YoY); however, R&D costs rose too."','他长得很高，背着沉重的行李在银行门口反复调整计划，还把数不清的藏书传给了乐于助人的孩子。','新款笔记本配备16GB DDR5内存、1TB NVMe SSD、2560×1440@144Hz屏幕及Wi-Fi 6E，电池容量99.9Wh，H2O含量低于0.05ppm。','今日待办：\n1、阅读《深入理解计算机系统》第3章；\n2、回复张经理的邮件（含2026年预算表）；\n3、晚上7点半去健身房！','我叫张𠮷，你好！','😀','你好😀世界，测试一下！','甲'.repeat(150),'今天使用OpenAI 123元，阅读《三体》。'.repeat(60)])assert.equal(canPrepareNativePlainRequest(text,language),true,text);
 for(const text of ['<speak>hi</speak>','\0','','甲。'.repeat(257),'甲'.repeat(8193)])assert.equal(canPrepareNativePlainRequest(text,language),false,text.slice(0,20));
 assert.equal(splitNativePlainRequest('甲'.repeat(1025),language).length,3);
 assert.throws(()=>splitNativePlainRequest('甲'.repeat(8193),language));
 assert.throws(()=>splitNativePlainRequest('甲。'.repeat(257),language));
});
