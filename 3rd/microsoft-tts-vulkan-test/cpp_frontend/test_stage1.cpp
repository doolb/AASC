// 阶段 1 对照测试：预期值由 build_stage1.sh 中的原 JS 实现产生，保持测试数据与实现独立。
#include "lexicon.hpp"
#include "wordbreaker.hpp"
#include "fst_whitelist.hpp"
#include <chrono>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <sys/resource.h>

using namespace cpp_frontend;
namespace {
void check(bool condition,const std::string& message) {if(!condition)throw std::runtime_error(message);}
struct Oracle {
    std::ifstream input;
    explicit Oracle(const std::string& path):input(path,std::ios::binary) {check(bool(input),"无法打开 JS 对照数据");}
    uint32_t number() {
        uint8_t bytes[4];input.read(reinterpret_cast<char*>(bytes),4);check(bool(input),"JS 对照数据截断");
        return uint32_t(bytes[0])|uint32_t(bytes[1])<<8|uint32_t(bytes[2])<<16|uint32_t(bytes[3])<<24;
    }
    std::vector<uint8_t> blob() {
        auto size=number();check(size<=32*1024*1024,"对照数据块过大");std::vector<uint8_t> bytes(size);
        input.read(reinterpret_cast<char*>(bytes.data()),size);check(bool(input),"JS 对照数据块截断");return bytes;
    }
    std::u16string string() {
        auto bytes=blob();return ResourceSlice{bytes.data(),bytes.size(),{}}.utf16(0,bytes.size());
    }
    std::vector<uint32_t> array() {
        auto size=number();check(size<=2000000,"对照数组过长");std::vector<uint32_t> out;out.reserve(size);
        for(uint32_t i=0;i<size;++i)out.push_back(number());
        return out;
    }
    std::vector<std::u16string> strings() {
        auto size=number();check(size<=65536,"对照字符串数组过长");std::vector<std::u16string> out;
        for(uint32_t i=0;i<size;++i)out.push_back(string());
        return out;
    }
    void vectorEquals(const std::vector<uint32_t>& actual,const std::string& label) {
        auto size=number();check(size==actual.size(),label+" 长度差异");
        for(size_t i=0;i<size;++i) {auto expected=number();check(expected==actual[i],label+" 索引 "+std::to_string(i)+
            " C++="+std::to_string(actual[i])+" JS="+std::to_string(expected));}
    }
    void numberEquals(uint64_t value,const std::string& label) {check(number()==value,label+" 数值差异");}
};
std::string describe(const std::u16string& text) {
    std::ostringstream out;out<<std::hex;
    for(auto c:text)out<<std::setw(4)<<std::setfill('0')<<uint32_t(c)<<' ';
    return out.str();
}
LexiconRecords readRecords(Oracle& oracle) {
    uint32_t size=oracle.number();if(size==0xffffffff)return std::nullopt;
    check(size<=512,"对照词典记录过多");std::vector<LexiconRecord> records;
    for(uint32_t i=0;i<size;++i) {
        LexiconRecord record;record.kind=oracle.number();
        if(record.kind==2)record.number=oracle.number();else record.text=oracle.string();records.push_back(std::move(record));
    }
    return records;
}
std::vector<Pronunciation> readPronunciations(Oracle& oracle) {
    uint32_t size=oracle.number();check(size<=512,"对照发音候选过多");std::vector<Pronunciation> out;
    for(uint32_t i=0;i<size;++i) {
        Pronunciation item;item.phones=oracle.string();item.flags=oracle.number();auto count=oracle.number();
        for(uint32_t j=0;j<count;++j)item.groups.push_back(oracle.array());
        out.push_back(std::move(item));
    }
    return out;
}
void objectEquals(Oracle& oracle,const FstObject& actual,const std::string& label) {
    oracle.numberEquals(actual.type,label+" type");
    switch(actual.type) {
    case 0: case 1: oracle.numberEquals(actual.value,label+" value");break;
    case 2: oracle.vectorEquals(actual.codes,label+" codes");break;
    case 3: oracle.numberEquals(actual.items.size(),label+" items");
        for(const auto& item:actual.items)objectEquals(oracle,item,label);
        break;
    case 5: {
        auto bytes=oracle.blob();check(bytes.size()==actual.bytes.size && std::equal(bytes.begin(),bytes.end(),actual.bytes.data),label+" bytes");break;
    }
    default: throw std::runtime_error("对照 FST 对象类型无效");
    }
}
FstObject readObject(Oracle& oracle) {
    FstObject out;out.type=oracle.number();
    switch(out.type) {
    case 0: case 1: out.value=oracle.number();break;
    case 2: out.codes=oracle.array();break;
    case 3: {auto count=oracle.number();check(count<=65536,"对照对象列表过长");
        for(uint32_t i=0;i<count;++i)out.items.push_back(readObject(oracle));
        break;}
    default: throw std::runtime_error("人工 FST 对象类型无效");
    }
    return out;
}
void graphEquals(Oracle& oracle,const FstGraph& graph) {
    oracle.vectorEquals(graph.labels,"FST labels");oracle.vectorEquals(graph.targets,"FST targets");
    oracle.vectorEquals(graph.flags,"FST flags");oracle.vectorEquals(graph.firstArc,"FST firstArc");
    oracle.vectorEquals(graph.degrees,"FST degrees");oracle.numberEquals(graph.next,"FST graph next");
    oracle.numberEquals(graph.position,"FST graph position");
}
FstGraph readGraph(Oracle& oracle) {
    FstGraph graph;graph.labels=oracle.array();graph.targets=oracle.array();graph.flags=oracle.array();
    graph.firstArc=oracle.array();graph.degrees=oracle.array();graph.next=oracle.number();graph.position=oracle.number();return graph;
}
std::vector<std::array<uint32_t,2>> readSpans(Oracle& oracle) {
    auto size=oracle.number();std::vector<std::array<uint32_t,2>> spans;
    for(uint32_t i=0;i<size;++i) {auto pair=oracle.array();check(pair.size()==2,"对照跨度长度无效");spans.push_back({pair[0],pair[1]});}
    return spans;
}
template<class Action> void rejects(Action&& action,const std::string& label) {
    bool threw=false;try{action();}catch(const std::exception&){threw=true;}check(threw,label+" 未拒绝无效输入");
}
double rssMB() {
    std::ifstream statm("/proc/self/statm");uint64_t virtualPages=0,residentPages=0;
    check(bool(statm>>virtualPages>>residentPages),"无法读取进程 RSS");
    return double(residentPages)*double(::sysconf(_SC_PAGESIZE))/(1024*1024);
}
void primitiveTests() {
    const std::vector<uint8_t> bytes{4,3,0x41,0,0x43,1,0x12,0x34,6,2,0xab,0xcd};
    FstReadOptions options;options.positionDependent=false;
    auto result=readNativeFstObject({bytes.data(),bytes.size(),{}},0,options);
    check(result.next==12 && result.position==10 && result.value.items.size()==3 &&
        result.value.items[0].value==0xfffffffd && result.value.items[1].value==0x1234 &&
        result.value.items[2].bytes.size==2 && result.value.items[2].bytes.u8(0)==0xab,"混合属性节点或逻辑位置差异");
    const uint8_t symbols[]{1,0x12,0x34};options.compression=0x13;
    auto decoded=readNativeFstSymbols({symbols,sizeof(symbols),{}},0,options);
    check(decoded.codes==std::vector<uint32_t>{0x1234} && decoded.next==3 && decoded.position==3,"0x13 大端符号差异");
    const uint8_t adjusted[]{0x7f,1};options.compression=0x15;options.positionDependent=true;options.position=64;
    decoded=readNativeFstSymbols({adjusted,sizeof(adjusted),{}},0,options);
    check(decoded.codes==std::vector<uint32_t>{66} && decoded.position==66,"符号逻辑位置修正差异");
    options.maximumLength=0;
    rejects([&]{readNativeFstSymbols({symbols,sizeof(symbols),{}},0,options);},"符号长度预算");
    options={};options.maximumNodes=1;
    rejects([&]{readNativeFstObject({bytes.data(),bytes.size(),{}},0,options);},"属性节点预算");
    options={};options.maximumDepth=0;
    rejects([&]{readNativeFstObject({bytes.data(),bytes.size(),{}},0,options);},"属性深度预算");
    rejects([]{nativeCharacterClass(65536);},"字符类越界");
    rejects([]{nativeWordsFromLabels(u"中文",{0});},"标签数量");
    // 重复 kind2 必须产生独立候选，不能把后续属性合并进前一个发音。
    LexiconRecords records=std::vector<LexiconRecord>{{1,u"a",0},{2,{},1},{3,u"\1",0},{2,{},2},{3,u"\2",0}};
    auto expanded=expandNativePronunciations(records,[](uint32_t g){return std::vector<uint32_t>{g+10};});
    check(expanded.size()==2 && expanded[0].flags==1 && expanded[1].flags==2 &&
        expanded[0].groups==std::vector<std::vector<uint32_t>>{{11}} &&
        expanded[1].groups==std::vector<std::vector<uint32_t>>{{12}},"重复标志发音候选差异");
    check(selectNativePronunciation(expanded,12)==std::optional<std::u16string>(u"a") &&
        !selectNativePronunciation(expanded,99),"精确属性发音选择差异");
}
void containerTests(const std::string& models,const Lexicon& zh,const Lexicon& en,const WordBreaker& breaker) {
    LanguageResources first(models+"/MSTTSLocZhCN.dat"),second(models+"/./MSTTSLocZhCN.dat");
    auto slice=first.find("461fd77bb1e76445adee81354818a303","029ca9f9906586459eb4457690c1a3c4",32*1024*1024);
    auto same=second.find("461fd77bb1e76445adee81354818a303","029ca9f9906586459eb4457690c1a3c4",32*1024*1024);
    check(slice.data==same.data && slice.data==zh.resource().data,"同进程 mmap 未共享");
    check(!slice.owner.owner_before(breaker.resource().owner) && !breaker.resource().owner.owner_before(slice.owner),"词典与分词模型未共享容器");
    auto temporary=loadNativeLexicon(models,"EnUS");check(temporary->resource().data==en.resource().data,"EnUS mmap 未共享");
    check(!first.find(std::string(32,'0'),std::string(32,'0')),"缺失 GUID 应为空");
    rejects([&]{first.find("bad",std::string(32,'0'));},"无效 GUID");
    rejects([&]{first.find("461fd77bb1e76445adee81354818a303","029ca9f9906586459eb4457690c1a3c4",1);},"资源大小预算");
    rejects([&]{loadLanguageResource(models,"../MSTTSLocZhCN.dat",std::string(32,'0'),std::string(32,'0'));},"路径白名单");
    // 小语言包也经相同 mmap 容器校验，切片退出容器作用域后仍有效。
    for(const auto* filename:{"ZhCN.mixlingual.dat","ZhCN.address.dat","ZhCN.name.dat","ZhCN.message.dat"}) {
        LanguageResources small(models+"/"+filename);check(!small.find(std::string(32,'0'),std::string(32,'0')),"小容器未知 GUID");
    }
}
void damagedModelTests(const Lexicon& zh,const WordBreaker& breaker,ResourceSlice fst) {
    for(size_t length:{size_t(0),size_t(19),size_t(127)}) {
        rejects([&]{parseNativeWordBreaker(breaker.resource().sub(0,length));},"截断分词模型");
        rejects([&]{parseNativeLexicon(zh.resource().sub(0,length));},"截断词典");
    }
    for(size_t length=0;length<24;++length)rejects([&]{parseNativeFstHeader(fst.sub(0,length));},"截断 FST 头");
    // 只复制待损坏的小模型区段作负例；绝不复制词典正文。
    auto model=breaker.resource();size_t networkEnd=model.u32(8);std::vector<uint8_t> bad(model.data,model.data+networkEnd);
    ResourceSlice badSlice{bad.data(),bad.size(),{}};
    rejects([&]{parseNativeWordBreaker(badSlice);},"缺少 embedding");
    rejects([&]{zh.lookup(u"");},"空词典输入");
    rejects([&]{zh.lookup(std::u16string(128,u'中'));},"长词典输入");
    rejects([&]{zh.lookup(u"a\n");},"词典控制字符");
    rejects([&]{zh.attributeGroup(0);},"零属性组");
    rejects([&]{zh.attributeGroup(uint32_t(zh.attributeGroupCount()+1));},"越界属性组");
    rejects([&]{breaker.predict(u"");},"空分词文本");
    rejects([&]{breaker.predict(std::u16string(1025,u'中'));},"长分词文本");
    rejects([&]{breaker.predict(std::u16string(1,0));},"分词 NUL");
}
} // namespace
int main(int argc,char** argv) {
    try {
        check(argc==3,"用法: cpp_frontend_stage1_test MODEL_DIRECTORY JS_REFERENCE.bin；请运行 build_stage1.sh");
        const std::string models=argv[1];primitiveTests();
        auto zh=loadNativeLexicon(models,"ZhCN"),en=loadNativeLexicon(models,"EnUS");
        auto breaker=loadNativeWordBreaker(models);check(bool(zh)&&bool(en)&&bool(breaker),"缺少阶段 1 资源");
        auto fst=loadNativeFstResource(models);auto network=parseNativeFstNetwork(fst,true);
        auto whitelist=createNativeFstWhitelist(std::move(network.graph),network.alphabet);auto toneResource=loadChineseToneData(models);
        check(bool(toneResource),"缺少声调资源");const auto& tones=*toneResource;
        const double loadedRSS=rssMB();
        check(whitelist.graph().firstArc.size()==160994 && whitelist.graph().labels.size()==282208,"真实 FST 图规模与任务基线不符");
        containerTests(models,*zh,*en,*breaker);damagedModelTests(*zh,*breaker,fst);
        Oracle oracle(argv[2]);check(oracle.string()==u"CPP_FRONTEND_STAGE1_V1","对照文件版本无效");
        auto folded=oracle.blob();check(folded.size()==65535*2,"BMP 对照长度无效");
        ResourceSlice foldBytes{folded.data(),folded.size(),{}};
        for(uint32_t code=1;code<=65535;++code)check(foldLexiconWord(std::u16string(1,char16_t(code)))==
            std::u16string(1,char16_t(foldBytes.u16((code-1)*2))),"BMP 折叠差异 U+"+std::to_string(code));
        check(oracle.number()==65536,"字符分类对照长度错误");
        for(uint32_t code=0;code<=65535;++code)oracle.numberEquals(nativeCharacterClass(code),"字符分类 "+std::to_string(code));
        std::cout<<"BMP fold: 65535/65535 PASS; character classes: 65536/65536 PASS\n";
        auto languageCount=oracle.number();check(languageCount==2,"词典语言数量错误");size_t wordTotal=0,groupTotal=0;
        for(uint32_t language=0;language<languageCount;++language) {
            auto name=oracle.string();const Lexicon& dictionary=name==u"ZhCN"?*zh:*en;
            uint32_t groupCount=oracle.number();check(groupCount==dictionary.attributeGroupCount(),"词典属性组数差异");
            for(uint32_t group=1;group<=groupCount;++group)oracle.vectorEquals(dictionary.attributeGroup(group),"属性组 "+std::to_string(group));
            groupTotal+=groupCount;auto count=oracle.number();check(count>=50,"词典样本不足");wordTotal+=count;
            for(uint32_t i=0;i<count;++i) {
                auto word=oracle.string();auto expectedRecords=readRecords(oracle);auto expectedPronunciations=readPronunciations(oracle);
                std::optional<std::vector<std::u16string>> expectedFirst;
                if(oracle.number())expectedFirst=oracle.strings();
                check(dictionary.lookup(word)==expectedRecords,"lookup 差异 "+describe(word));
                check(dictionary.pronunciations(word)==expectedPronunciations,"pronunciations 差异 "+describe(word));
                check(dictionary.firstPronunciation(word)==expectedFirst,"firstPronunciation 差异 "+describe(word));
            }
        }
        for(const auto* table:{&tones.repeatPairs,&tones.verbPairs}) {
            oracle.numberEquals(table->size(),"声调词对数量");for(const auto& pair:*table)
                check(oracle.string()==pair[0] && oracle.string()==pair[1],"声调词对差异");
        }
        std::cout<<"Lexicon: "<<wordTotal<<'/'<<wordTotal<<" lookup/pronunciations/firstPronunciation PASS; all attribute groups: "
            <<groupTotal<<'/'<<groupTotal<<" PASS; tone pairs: "<<tones.repeatPairs.size()+tones.verbPairs.size()<<" PASS\n";
        const auto& h=network.header;
        for(auto value:{h.signature,h.compression,h.version,h.extensionEnd,h.metadata,h.headerEnd,h.networkCount,h.flag,h.mode,h.reserved,h.resourceType})
            oracle.numberEquals(value,"FST header");
        oracle.vectorEquals(h.offsets,"FST offsets");std::vector<uint32_t> prefix;
        for(auto value:network.properties.prefix)prefix.push_back(uint32_t(value));
        oracle.vectorEquals(prefix,"FST prefix");
        oracle.numberEquals(network.properties.properties.size(),"FST property count");
        for(const auto& property:network.properties.properties) {
            objectEquals(oracle,property.key,"property key");objectEquals(oracle,property.value,"property value");
            oracle.numberEquals(property.consumed,"property consumed");oracle.numberEquals(property.position,"property position");
        }
        oracle.numberEquals(network.properties.next,"properties next");oracle.numberEquals(network.properties.position,"properties position");
        objectEquals(oracle,network.alphabet.node,"alphabet");oracle.numberEquals(network.alphabet.arity,"alphabet arity");
        oracle.vectorEquals(network.alphabet.pairs,"alphabet pairs");oracle.numberEquals(network.alphabet.consumed,"alphabet consumed");
        oracle.numberEquals(network.alphabet.next,"alphabet next");oracle.numberEquals(network.alphabet.position,"alphabet position");
        graphEquals(oracle,whitelist.graph());oracle.numberEquals(whitelist.alt,"whitelist alt");oracle.numberEquals(whitelist.end,"whitelist end");
        size_t pairCount=network.alphabet.pairCount();oracle.numberEquals(pairCount,"classification count");
        for(uint32_t label=0;label<pairCount;++label)oracle.numberEquals(whitelist.classification(label),"classification");
        std::cout<<"FST header/properties/alphabet PASS; all 160994 states / 282208 arcs (five flat arrays): PASS\n";
        // 构造期的中性属性树退出后，运行时只保留紧凑图和数值索引。
        network=FstNetwork{};
        auto sentenceCount=oracle.number();check(sentenceCount>=30,"分词句数不足");size_t labelCount=0;
        for(uint32_t i=0;i<sentenceCount;++i) {
            auto text=oracle.string();auto labels=oracle.array();auto words=oracle.strings();labelCount+=labels.size();
            check(breaker->predict(text)==labels,"BLSTM 预测标签差异 #"+std::to_string(i)+" "+describe(text));
            check(breaker->segment(text)==words,"BLSTM 分词差异 #"+std::to_string(i)+" "+describe(text));
        }
        auto repairCount=oracle.number();
        for(uint32_t i=0;i<repairCount;++i) {
            auto text=oracle.string();auto labels=oracle.array();auto words=oracle.strings();
            check(nativeWordsFromLabels(text,labels)==words,"标签后处理差异 #"+std::to_string(i));
        }
        std::cout<<"BLSTM: "<<sentenceCount<<'/'<<sentenceCount<<" sentences, "<<labelCount<<'/'<<labelCount<<
            " UTF-16 labels PASS; label repair: "<<repairCount<<'/'<<repairCount<<" PASS\n";
        auto whitelistCount=oracle.number();check(whitelistCount>=30,"白名单句数不足");size_t spanCount=0;bool have5000=false;
        for(uint32_t i=0;i<whitelistCount;++i) {
            auto text=oracle.string();auto spans=readSpans(oracle);spanCount+=spans.size();have5000|=text.size()==5000;
            check(whitelist.findMatches(text)==spans,"FST 跨度差异 #"+std::to_string(i)+" "+describe(text.substr(0,100)));
        }
        check(have5000,"缺少 5000 码元输入");
        auto longText=oracle.string();auto longWords=oracle.strings();auto longSpans=readSpans(oracle);check(longText.size()==148,"长句不是 148 码元");
        check(breaker->segment(longText)==longWords && whitelist.findMatches(longText)==longSpans,"148 字长句差异");
        std::cout<<"Whitelist: "<<whitelistCount<<'/'<<whitelistCount<<" sentences, "<<spanCount<<'/'<<spanCount<<" spans PASS (includes 5000 UTF-16 units)\n";
        auto integerCount=oracle.number();
        for(uint32_t i=0;i<integerCount;++i) {
            auto bytes=oracle.blob();bool expected=oracle.number()!=0;std::optional<FstInteger> result;
            try{result=readNativeFstInteger({bytes.data(),bytes.size(),{}});}catch(const std::exception&){}
            check(bool(result)==expected,"变长整数接受/拒绝差异");
            if(expected) {oracle.numberEquals(uint32_t(result->value),"integer value");oracle.numberEquals(result->next,"integer next");}
        }
        auto fixtureCount=oracle.number();size_t fixtureCases=0;
        for(uint32_t i=0;i<fixtureCount;++i) {
            FstAlphabet alphabet;alphabet.node=readObject(oracle);alphabet.arity=oracle.number();alphabet.pairs=oracle.array();
            auto graph=readGraph(oracle);auto matcher=createNativeFstWhitelist(graph,alphabet);auto count=oracle.number();fixtureCases+=count;
            for(uint32_t j=0;j<count;++j) {auto text=oracle.string();auto spans=readSpans(oracle);check(matcher.findMatches(text)==spans,"人工图跨度差异");}
            rejects([&]{matcher.findMatches(u"一二",1);},"FST 搜索预算");
            rejects([&]{matcher.findMatches(std::u16string(1,0));},"FST NUL");
            auto damaged=graph;damaged.targets[0]=uint32_t(damaged.firstArc.size());
            rejects([&]{createNativeFstWhitelist(damaged,alphabet);},"FST 目标越界");
        }
        check(oracle.string()==u"END_STAGE1" && oracle.input.peek()==std::char_traits<char>::eof(),"JS 对照文件未完全消费");
        std::cout<<"Varints: "<<integerCount<<'/'<<integerCount<<" PASS; synthetic FST: "<<fixtureCount<<" graphs / "<<fixtureCases<<" cases PASS; invalid-input and mmap sharing: PASS\n";
        const double validatedRSS=rssMB();
        // 先预热，再取 21 次实际完整调用的中位数；校验结果在计时区外，避免影响数据。
        for(int i=0;i<3;++i){breaker->segment(longText);whitelist.findMatches(longText);}
        std::vector<double> segmentTimes,whitelistTimes,combinedTimes;
        for(int i=0;i<21;++i) {
            auto start=std::chrono::steady_clock::now();auto words=breaker->segment(longText);
            auto middle=std::chrono::steady_clock::now();auto spans=whitelist.findMatches(longText);
            auto finish=std::chrono::steady_clock::now();
            check(words==longWords && spans==longSpans,"基准重复调用不一致");
            segmentTimes.push_back(std::chrono::duration<double,std::milli>(middle-start).count());
            whitelistTimes.push_back(std::chrono::duration<double,std::milli>(finish-middle).count());
            combinedTimes.push_back(std::chrono::duration<double,std::milli>(finish-start).count());
        }
        const auto median=[](std::vector<double> values){std::sort(values.begin(),values.end());return values[values.size()/2];};
        struct rusage usage{};check(::getrusage(RUSAGE_SELF,&usage)==0,"无法读取峰值 RSS");
        std::cout<<std::fixed<<std::setprecision(3)<<"RSS (MiB): after_full_load="<<loadedRSS<<"; after_validation="<<validatedRSS
            <<"; peak="<<double(usage.ru_maxrss)/1024<<"\n148 UTF-16 units, median of 21 (ms): segment="<<median(segmentTimes)
            <<"; whitelist="<<median(whitelistTimes)<<"; combined="<<median(combinedTimes)<<"\nALL STAGE 1 CHECKS PASS\n";
        return 0;
    } catch(const std::exception& error) {std::cerr<<"STAGE 1 FAIL: "<<error.what()<<'\n';return 1;}
}
