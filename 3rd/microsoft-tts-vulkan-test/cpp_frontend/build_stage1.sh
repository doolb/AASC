#!/usr/bin/env bash
# 阶段 1 可复现对照：Node 仅生成本机临时预期值，C++ 库和测试不依赖 Node。
set -euo pipefail
source_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_dir="$(cd -- "$source_dir/.." && pwd)"
model_dir="${STAGE1_MODEL_DIR:-$project_dir/../tts-server/models/extracted}"
cache_dir="$project_dir/.cache"
mkdir -p -- "$cache_dir"
"${CXX:-g++}" -std=c++17 -O3 -Wall -Wextra -Wpedantic "$source_dir/test_stage1.cpp" -o "$cache_dir/cpp_frontend_stage1_test"
if [[ "${1:-}" == "--compile-only" ]]; then exit 0; fi
node --input-type=module - "$project_dir" "$model_dir" "$cache_dir/cpp_frontend_stage1_reference.bin" <<'NODE'
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const [project,models,destination]=process.argv.slice(2);
const moduleAt=async(name)=>import(pathToFileURL(`${project}/${name}.mjs`).href);
const lex=await moduleAt('native_lexicon'),wb=await moduleAt('native_wordbreaker');
const ner=await moduleAt('native_fst_ner'),white=await moduleAt('native_fst_whitelist'),resources=await moduleAt('language_resources');
const fd=fs.openSync(destination,'w');
const write=(bytes)=>{let at=0;while(at<bytes.length)at+=fs.writeSync(fd,bytes,at,bytes.length-at);};
const u32=(value)=>{const bytes=Buffer.allocUnsafe(4);bytes.writeUInt32LE(value>>>0);write(bytes);};
const blob=(bytes)=>{u32(bytes.length);write(bytes);};
const string=(value)=>blob(Buffer.from(value,'utf16le'));
const array=(values)=>{u32(values.length);const bytes=Buffer.allocUnsafe(values.length*4);for(let i=0;i<values.length;i++)bytes.writeUInt32LE(values[i]>>>0,i*4);write(bytes);};
const strings=(values)=>{u32(values.length);for(const value of values)string(value);};
const object=(value)=>{u32(value.type);switch(value.type){case 0:case 1:u32(value.value);break;case 2:array(value.codes);break;case 3:u32(value.items.length);for(const item of value.items)object(item);break;case 5:blob(Buffer.from(value.bytes));break;default:throw Error('未知对象');}};
const records=(items)=>{u32(items===null?0xffffffff:items.length);for(const item of items??[]){u32(item.kind);if(item.kind===2)u32(item.value);else string(item.value);}};
const pronunciations=(items)=>{u32(items.length);for(const item of items){string(item.phones);u32(item.flags);u32(item.groups.length);for(const group of item.groups)array(group);}};
const graphOutput=(graph)=>{for(const field of ['labels','targets','flags','firstArc','degrees'])array(graph[field]);u32(graph.next);u32(graph.position);};
const fstBytes=resources.loadLanguageResource(models,'MSTTSLocZhCN.dat','32c53426ab703b49bb8429f8dd226a00','32c53426ab703b49bb8429f8dd226a00',32*1024*1024);
const header=ner.parseNativeFstHeader(fstBytes),properties=ner.readNativeFstProperties(fstBytes,{positionDependent:true});
const alphabet=ner.readNativeFstAlphabet(fstBytes,{positionDependent:true}),graph=ner.readNativeFstGraph(fstBytes,{positionDependent:true});
const matcher=white.createNativeFstWhitelist(graph,alphabet),breaker=wb.loadNativeWordBreaker(models);
const longText=('今天我们来到美丽的城市参观博物馆学习科学知识随后走进公园欣赏鲜花讨论人工智能语言模型和语音合成技术如何帮助人们更好地沟通交流以及未来的生活方式').repeat(4).slice(0,148);
if(longText.length!==148)throw Error('长句长度错误');
try {
    string('CPP_FRONTEND_STAGE1_V1');
    const folded=Buffer.alloc(65535*2);for(let c=1;c<=65535;c++)folded.writeUInt16LE(lex.foldNativeLexiconWord(String.fromCharCode(c)).charCodeAt(0),(c-1)*2);blob(folded);
    array(Array.from({length:65536},(_,c)=>wb.nativeCharacterClass(c)));
    const words=['中国','中文','你好','世界','今天','天气','重庆','银行','音乐','快乐','长大','长江','重新','重要','重重','行走','一行','行为','朝阳','朝代','还原','还是','地道','的','得','地','着','了','嗯','啊','女儿','绿','上海','北京','天津','中华人民共和国','阿里巴巴','微软','人工智能','语音合成','未登录词测试甲乙丙丁','龘','𠮷','😀','𠮷野家','你好😀','A','a','I','i','hello','Hello','HELLO','world','World','WORLD','read','READ','Read','lead','LEAD','NASA','nasa','FBI','USA','US','USa','SQL','CPU','GPU','AI','OpenAI','Microsoft','microsoft','API','HTTP','USB','HTML','TV','ABC','abc','PhD','Dr.','U.S.A.','hello-world',"don't",'12.5%','123','ZzNonexistentWord9347','İ','ı','Σ','ΟΣ','ẞ','K','ＡＢＣ','École','ÉCOLE','\ud800','\udc00','𐐀'];
    u32(2);
    for(const language of ['ZhCN','EnUS']) {
        string(language);const dictionary=lex.loadNativeLexicon(models,language);
        // 连未在样本词中出现的属性组也做逐项比较。
        const bytes=resources.loadLanguageResource(models,`MSTTSLoc${language}.dat`,'461fd77bb1e76445adee81354818a303','029ca9f9906586459eb4457690c1a3c4',32*1024*1024);
        const groups=bytes.readUInt32LE(0x74)/4;u32(groups);
        for(let group=1;group<=groups;group++)array(dictionary.attributeGroup(group));
        u32(words.length);
        for(const word of words){string(word);records(dictionary.lookup(word));pronunciations(dictionary.pronunciations(word));const first=dictionary.firstPronunciation(word);u32(first===null?0:1);if(first!==null)strings(first);}
    }
    const tones=resources.loadChineseToneData(models);
    for(const table of [tones.repeatPairs,tones.verbPairs]){u32(table.length);for(const pair of table){string(pair[0]);string(pair[1]);}}
    for(const field of ['signature','compression','version','extensionEnd','metadata','headerEnd','networkCount','flag','mode','reserved','resourceType'])u32(header[field]);array(header.offsets);
    array(properties.prefix);u32(properties.properties.length);
    for(const property of properties.properties){object(property.key);object(property.value);u32(property.consumed);u32(property.position);}u32(properties.next);u32(properties.position);
    object(alphabet.node);u32(alphabet.arity);array(alphabet.pairs.flat());u32(alphabet.consumed);u32(alphabet.next);u32(alphabet.position);
    graphOutput(graph);u32(matcher.alt);u32(matcher.end);array(alphabet.pairs.map((_,i)=>matcher.classification(i)));
    const sentences=['今天天气很好，欢迎来到这里。','中华人民共和国万岁！','重庆银行行长在重庆长大。','南京市长江大桥。','研究生命起源。','乒乓球拍卖完了。','我们一起学习自然语言处理和人工智能。','中文 hello-world don\'t 12.5%','! .7 -AB','𠮷野家今天开业😀欢迎光临！','😀𠮷😀𠮷','𠮷','😀','Hello World! 这是 AI 2026。','CPU和GPU支持C++17与Android ARM64。','价格为１２３．４５元，增长12.5%。','①②③⑩㊿零一二三四五六七八九。','ＡＢＣａｂｃ École naïve Straße İΣ。','空格  多个\t制表符\n换行\r回车','\u2000你好\u200b世界\u3000','……——--..！！？？','foo-bar can\'t O\'Reilly 3.14159%','https://example.com/test?id=123','2026年12月9日星期三上午十点。','重重困难没有阻挡他们重新出发。','地地道道的音乐家觉得很快乐。','手机号码13800138000请不要重复。','北京上海广州深圳杭州成都武汉西安。','一个人两个人三个人都在这里。','汉字\ud800中文\udc00测试','\u9fcc\u9fcd\u3400\u4e00\u9fff','欢迎使用微软语音合成测试系统。','长长的路我们慢慢地走。','123abc 456def ABC中文123','a','中','。','  ','English_only','😀中文😀English𠮷123',longText];
    for(const length of [17,18,19,20,21,37,38,39,40,41,79,80,81,1024])sentences.push('天地玄黄宇宙洪荒日月盈昃辰宿列张'.repeat(64).slice(0,length));
    let seed=0x53f30;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
    const tokens=['中','文','你','好','一','二','长','重','行','乐','的','得','地','着','了','A','z','é','İ','9','％','1','.','-','\'',' ','，','。','😀','𠮷','\ud800','\udc00','\u200b'];
    for(let sample=0;sample<64;sample++){let text='';const count=1+random()%72;for(let i=0;i<count;i++)text+=tokens[random()%tokens.length];sentences.push(text);}
    u32(sentences.length);
    for(const text of sentences){string(text);array(breaker.predict(text));strings(breaker.segment(text));}
    // 标签后处理额外用随机标签覆盖，防止分类/修复错误恰好被真实网络预测掩盖。
    u32(128);
    for(let sample=0;sample<128;sample++){let text='';const count=1+random()%100;for(let i=0;i<count;i++)text+=tokens[random()%tokens.length];const labels=Array.from({length:text.length},()=>random()%4);string(text);array(labels);strings(wb.nativeWordsFromLabels(text,labels));}
    const whitelistSentences=[...sentences.slice(0,41),'','今天天气很好，欢迎来到这里。'.repeat(400).slice(0,5000),'中国中国中国','中华人民共和国中华人民共和国','😀今天天气很好，欢迎来到这里。','北京大学北京大学生','一二，一一二。'];
    // 从图中选取真实可接受词，确保正例、连续命中与前缀重叠实际触发。
    const pairCodes=alphabet.pairs.map(([left])=>alphabet.node.items[left-2].codes);
    const accepted=[];let visits=0;
    const enumerate=(state,text,path,depth)=>{
        if(accepted.length>=96||depth>64||++visits>100000)return;
        if(path.has(state))return;const nextPath=new Set(path);nextPath.add(state);
        for(let i=graph.firstArc[state],last=i+graph.degrees[state];graph.degrees[state]&&i<last;i++){
            const label=graph.labels[i];if(label===matcher.end){if(text&&!accepted.includes(text))accepted.push(text);continue;}
            enumerate(graph.targets[i],label===matcher.alt?text:text+String.fromCodePoint(...pairCodes[label]),nextPath,depth+1);
            if(accepted.length>=96)return;
        }
    };
    enumerate(0,'',new Set(),0);if(accepted.length<30)throw Error('真实白名单正例不足');
    for(const term of accepted)whitelistSentences.push(term,`😀${term}${term}。`);
    const overlap=accepted.find(short=>accepted.some(long=>long.length>short.length&&long.startsWith(short)));
    if(overlap){const long=accepted.find(term=>term.length>overlap.length&&term.startsWith(overlap));whitelistSentences.push(long+overlap);}
    u32(whitelistSentences.length);let hits=0;
    for(const text of whitelistSentences){string(text);const spans=matcher.findMatches(text);u32(spans.length);for(const span of spans)array(span);hits+=spans.length;}
    string(longText);strings(breaker.segment(longText));const longSpans=matcher.findMatches(longText);u32(longSpans.length);for(const span of longSpans)array(span);
    // 对照变长整数的有符号环绕和损坏输入；随机字节同时覆盖合法与拒绝分支。
    const integerInputs=[[99,0x81,1],[0xc1,1],[0xff,0xff,0xff,0xff,0x7f],[0x40],[],[0x80],[0x80,0x80,0x80,0x80,0x80,0]];
    for(let i=0;i<256;i++)integerInputs.push(Array.from({length:random()%8},()=>random()&255));
    u32(integerInputs.length);for(const values of integerInputs){const bytes=Buffer.from(values);blob(bytes);let result;try{result=ner.readNativeFstInteger(bytes);}catch{}u32(result?1:0);if(result){u32(result.value);u32(result.next);}}
    // 原参考单测中的重叠、空转移、重复根标签，加上一个空转移自环。
    const symbols=['*ALTCHAIN*','</noun%COST=0%POS=0%NOFST=0>','一','二'];
    const fixtureAlphabet={arity:2,node:{type:3,items:symbols.map(text=>({type:2,codes:Array.from(text,c=>c.codePointAt(0))}))},pairs:[[2,2],[3,0],[4,4],[5,5]]};
    const fixtures=[
        {labels:[2,1,0,3,1],targets:[1,4,2,3,4],flags:[1,2,1,1,3],firstArc:[0,1,3,4,0xffffffff],degrees:[1,2,1,1,0]},
        {labels:[2,2,1],targets:[1,2,3],flags:[0,1,3],firstArc:[0,0xffffffff,2,0xffffffff],degrees:[2,0,1,0]},
        {labels:[0,2,1],targets:[1,2,3],flags:[1,1,3],firstArc:[0,1,2,0xffffffff],degrees:[1,1,1,0]},
        {labels:[0,2,1],targets:[0,1,2],flags:[0,1,3],firstArc:[0,2,0xffffffff],degrees:[2,1,0]}
    ];
    u32(fixtures.length);
    for(const fixture of fixtures){object(fixtureAlphabet.node);u32(2);array(fixtureAlphabet.pairs.flat());graphOutput({...fixture,next:0,position:0});const matcher=white.createNativeFstWhitelist(fixture,fixtureAlphabet);const cases=['😀一二，一一二。','一','一二一二','无匹配',''];u32(cases.length);for(const text of cases){string(text);const spans=matcher.findMatches(text);u32(spans.length);for(const span of spans)array(span);}}
    string('END_STAGE1');
    console.log(`JS oracle: BMP=65535; lexicon=${words.length}×2; BLSTM=${sentences.length}; label-repair=128; whitelist=${whitelistSentences.length}; spans=${hits}; graph=${graph.firstArc.length}/${graph.labels.length}`);
} finally {fs.closeSync(fd);}
NODE
"$cache_dir/cpp_frontend_stage1_test" "$model_dir" "$cache_dir/cpp_frontend_stage1_reference.bin"
# 本机存在 NDK 时完整链接 ARM64 可执行文件；临时产物退出即删除。
ndk_dir="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
if [[ -z "$ndk_dir" && -d /opt/android-sdk/ndk ]]; then
    ndk_dir="$(find /opt/android-sdk/ndk -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
fi
arm_cxx="${STAGE1_ARM64_CXX:-${ndk_dir:+$ndk_dir/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang++}}"
if [[ -n "$arm_cxx" && -x "$arm_cxx" ]]; then
    arm_output="$(mktemp /tmp/cpp_frontend_stage1_arm64.XXXXXX)"
    trap 'if [[ -f "$arm_output" ]]; then unlink -- "$arm_output"; fi' EXIT
    "$arm_cxx" -std=c++17 -O3 -Wall -Wextra -Wpedantic "$source_dir/test_stage1.cpp" -o "$arm_output"
    file "$arm_output"
    printf '%s\n' 'ARM64 cross-compile: PASS (linked, temporary output removed on exit)'
else
    printf '%s\n' 'ARM64 cross-compile: SKIP (NDK compiler not found; set STAGE1_ARM64_CXX)'
fi
