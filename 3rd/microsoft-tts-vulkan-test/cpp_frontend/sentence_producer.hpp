#pragma once
// 纯 C++17 原 0d7d40 句子切分器、词元状态机与持久括号/引号状态机
// 复刻 native_sentence_*.mjs，仅依赖只读 mmap 语言资源，零第三方库依赖。

#include "language_resources.hpp"
#include <algorithm>
#include <array>
#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace cpp_frontend {

// 原 CRT 空白谓词（与 native_tn_network.mjs isNativeTnSpace 逐码元一致）
inline bool isTnSpace(uint16_t code) {
    if ((code >= 9 && code <= 13) || (code >= 8192 && code <= 8202)) return true;
    switch (code) {
        case 32: case 133: case 160: case 5760:
        case 8232: case 8233: case 8239: case 8287: case 12288:
            return true;
        default:
            return false;
    }
}

// 原句子扫描器空白谓词（与 native_sentence_space.mjs 一致）
inline bool isSentenceSpace(uint16_t code) {
    return isTnSpace(code) || (code >= 1 && code <= 31) || (code >= 127 && code <= 159) ||
           code == 0x200b || code == 0x2060 || code == 0x2420 || (code >= 0x2422 && code <= 0x2424);
}

namespace detail {

struct U16Range { uint16_t first; uint16_t last; };

inline bool inRanges(const U16Range* ranges, size_t count, uint16_t code) {
    size_t lo = 0, hi = count;
    while (lo < hi) {
        const size_t mid = lo + (hi - lo) / 2;
        if (code < ranges[mid].first) hi = mid;
        else if (code > ranges[mid].last) lo = mid + 1;
        else return true;
    }
    return false;
}

// Unicode 3.0.0 句子字符属性表（与 data/unicode-3-sentence-properties.json 完全一致）
inline constexpr U16Range kU3Upper[] = {
    {65,90},{192,214},{216,222},{256,256},{258,258},{260,260},{262,262},{264,264},{266,266},{268,268},
    {270,270},{272,272},{274,274},{276,276},{278,278},{280,280},{282,282},{284,284},{286,286},{288,288},
    {290,290},{292,292},{294,294},{296,296},{298,298},{300,300},{302,302},{304,304},{306,306},{308,308},
    {310,310},{313,313},{315,315},{317,317},{319,319},{321,321},{323,323},{325,325},{327,327},{330,330},
    {332,332},{334,334},{336,336},{338,338},{340,340},{342,342},{344,344},{346,346},{348,348},{350,350},
    {352,352},{354,354},{356,356},{358,358},{360,360},{362,362},{364,364},{366,366},{368,368},{370,370},
    {372,372},{374,374},{376,377},{379,379},{381,381},{385,386},{388,388},{390,391},{393,395},{398,401},
    {403,404},{406,408},{412,413},{415,416},{418,418},{420,420},{422,423},{425,425},{428,428},{430,431},
    {433,435},{437,437},{439,440},{444,444},{452,453},{455,456},{458,459},{461,461},{463,463},{465,465},
    {467,467},{469,469},{471,471},{473,473},{475,475},{478,478},{480,480},{482,482},{484,484},{486,486},
    {488,488},{490,490},{492,492},{494,494},{497,498},{500,500},{502,504},{506,506},{508,508},{510,510},
    {512,512},{514,514},{516,516},{518,518},{520,520},{522,522},{524,524},{526,526},{528,528},{530,530},
    {532,532},{534,534},{536,536},{538,538},{540,540},{542,542},{546,546},{548,548},{550,550},{552,552},
    {554,554},{556,556},{558,558},{560,560},{562,562},{902,902},{904,906},{908,908},{910,911},{913,929},
    {931,939},{978,980},{986,986},{988,988},{990,990},{992,992},{994,994},{996,996},{998,998},{1000,1000},
    {1002,1002},{1004,1004},{1006,1006},{1024,1071},{1120,1120},{1122,1122},{1124,1124},{1126,1126},{1128,1128},{1130,1130},
    {1132,1132},{1134,1134},{1136,1136},{1138,1138},{1140,1140},{1142,1142},{1144,1144},{1146,1146},{1148,1148},{1150,1150},
    {1152,1152},{1164,1164},{1166,1166},{1168,1168},{1170,1170},{1172,1172},{1174,1174},{1176,1176},{1178,1178},{1180,1180},
    {1182,1182},{1184,1184},{1186,1186},{1188,1188},{1190,1190},{1192,1192},{1194,1194},{1196,1196},{1198,1198},{1200,1200},
    {1202,1202},{1204,1204},{1206,1206},{1208,1208},{1210,1210},{1212,1212},{1214,1214},{1216,1217},{1219,1219},{1223,1223},
    {1227,1227},{1232,1232},{1234,1234},{1236,1236},{1238,1238},{1240,1240},{1242,1242},{1244,1244},{1246,1246},{1248,1248},
    {1250,1250},{1252,1252},{1254,1254},{1256,1256},{1258,1258},{1260,1260},{1262,1262},{1264,1264},{1266,1266},{1268,1268},
    {1272,1272},{1329,1366},{4256,4293},{7680,7680},{7682,7682},{7684,7684},{7686,7686},{7688,7688},{7690,7690},{7692,7692},
    {7694,7694},{7696,7696},{7698,7698},{7700,7700},{7702,7702},{7704,7704},{7706,7706},{7708,7708},{7710,7710},{7712,7712},
    {7714,7714},{7716,7716},{7718,7718},{7720,7720},{7722,7722},{7724,7724},{7726,7726},{7728,7728},{7730,7730},{7732,7732},
    {7734,7734},{7736,7736},{7738,7738},{7740,7740},{7742,7742},{7744,7744},{7746,7746},{7748,7748},{7750,7750},{7752,7752},
    {7754,7754},{7756,7756},{7758,7758},{7760,7760},{7762,7762},{7764,7764},{7766,7766},{7768,7768},{7770,7770},{7772,7772},
    {7774,7774},{7776,7776},{7778,7778},{7780,7780},{7782,7782},{7784,7784},{7786,7786},{7788,7788},{7790,7790},{7792,7792},
    {7794,7794},{7796,7796},{7798,7798},{7800,7800},{7802,7802},{7804,7804},{7806,7806},{7808,7808},{7810,7810},{7812,7812},
    {7814,7814},{7816,7816},{7818,7818},{7820,7820},{7822,7822},{7824,7824},{7826,7826},{7828,7828},{7840,7840},{7842,7842},
    {7844,7844},{7846,7846},{7848,7848},{7850,7850},{7852,7852},{7854,7854},{7856,7856},{7858,7858},{7860,7860},{7862,7862},
    {7864,7864},{7866,7866},{7868,7868},{7870,7870},{7872,7872},{7874,7874},{7876,7876},{7878,7878},{7880,7880},{7882,7882},
    {7884,7884},{7886,7886},{7888,7888},{7890,7890},{7892,7892},{7894,7894},{7896,7896},{7898,7898},{7900,7900},{7902,7902},
    {7904,7904},{7906,7906},{7908,7908},{7910,7910},{7912,7912},{7914,7914},{7916,7916},{7918,7918},{7920,7920},{7922,7922},
    {7924,7924},{7926,7926},{7928,7928},{7944,7951},{7960,7965},{7976,7983},{7992,7999},{8008,8013},{8025,8025},{8027,8027},
    {8029,8029},{8031,8031},{8040,8047},{8072,8079},{8088,8095},{8104,8111},{8120,8124},{8136,8140},{8152,8155},{8168,8172},
    {8184,8188},{8450,8450},{8455,8455},{8459,8461},{8464,8466},{8469,8469},{8473,8477},{8484,8484},{8486,8486},{8488,8488},
    {8490,8493},{8496,8497},{8499,8499},{65313,65338}
};

inline constexpr U16Range kU3Lower[] = {
    {97,122},{170,170},{181,181},{186,186},{223,246},{248,255},{257,257},{259,259},{261,261},{263,263},
    {265,265},{267,267},{269,269},{271,271},{273,273},{275,275},{277,277},{279,279},{281,281},{283,283},
    {285,285},{287,287},{289,289},{291,291},{293,293},{295,295},{297,297},{299,299},{301,301},{303,303},
    {305,305},{307,307},{309,309},{311,312},{314,314},{316,316},{318,318},{320,320},{322,322},{324,324},
    {326,326},{328,329},{331,331},{333,333},{335,335},{337,337},{339,339},{341,341},{343,343},{345,345},
    {347,347},{349,349},{351,351},{353,353},{355,355},{357,357},{359,359},{361,361},{363,363},{365,365},
    {367,367},{369,369},{371,371},{373,373},{375,375},{378,378},{380,380},{382,384},{387,387},{389,389},
    {392,392},{396,397},{402,402},{405,405},{409,411},{414,414},{417,417},{419,419},{421,421},{424,424},
    {426,427},{429,429},{432,432},{436,436},{438,438},{441,442},{445,447},{453,454},{456,457},{459,460},
    {462,462},{464,464},{466,466},{468,468},{470,470},{472,472},{474,474},{476,477},{479,479},{481,481},
    {483,483},{485,485},{487,487},{489,489},{491,491},{493,493},{495,496},{498,499},{501,501},{505,505},
    {507,507},{509,509},{511,511},{513,513},{515,515},{517,517},{519,519},{521,521},{523,523},{525,525},
    {527,527},{529,529},{531,531},{533,533},{535,535},{537,537},{539,539},{541,541},{543,543},{547,547},
    {549,549},{551,551},{553,553},{555,555},{557,557},{559,559},{561,561},{563,563},{592,685},{912,912},
    {940,974},{976,977},{981,983},{987,987},{989,989},{991,991},{993,993},{995,995},{997,997},{999,999},
    {1001,1001},{1003,1003},{1005,1005},{1007,1011},{1072,1119},{1121,1121},{1123,1123},{1125,1125},{1127,1127},{1129,1129},
    {1131,1131},{1133,1133},{1135,1135},{1137,1137},{1139,1139},{1141,1141},{1143,1143},{1145,1145},{1147,1147},{1149,1149},
    {1151,1151},{1153,1153},{1165,1165},{1167,1167},{1169,1169},{1171,1171},{1173,1173},{1175,1175},{1177,1177},{1179,1179},
    {1181,1181},{1183,1183},{1185,1185},{1187,1187},{1189,1189},{1191,1191},{1193,1193},{1195,1195},{1197,1197},{1199,1199},
    {1201,1201},{1203,1203},{1205,1205},{1207,1207},{1209,1209},{1211,1211},{1213,1213},{1215,1215},{1218,1218},{1220,1220},
    {1224,1224},{1228,1228},{1233,1233},{1235,1235},{1237,1237},{1239,1239},{1241,1241},{1243,1243},{1245,1245},{1247,1247},
    {1249,1249},{1251,1251},{1253,1253},{1255,1255},{1257,1257},{1259,1259},{1261,1261},{1263,1263},{1265,1265},{1267,1267},
    {1269,1269},{1273,1273},{1377,1415},{7681,7681},{7683,7683},{7685,7685},{7687,7687},{7689,7689},{7691,7691},{7693,7693},
    {7695,7695},{7697,7697},{7699,7699},{7701,7701},{7703,7703},{7705,7705},{7707,7707},{7709,7709},{7711,7711},{7713,7713},
    {7715,7715},{7717,7717},{7719,7719},{7721,7721},{7723,7723},{7725,7725},{7727,7727},{7729,7729},{7731,7731},{7733,7733},
    {7735,7735},{7737,7737},{7739,7739},{7741,7741},{7743,7743},{7745,7745},{7747,7747},{7749,7749},{7751,7751},{7753,7753},
    {7755,7755},{7757,7757},{7759,7759},{7761,7761},{7763,7763},{7765,7765},{7767,7767},{7769,7769},{7771,7771},{7773,7773},
    {7775,7775},{7777,7777},{7779,7779},{7781,7781},{7783,7783},{7785,7785},{7787,7787},{7789,7789},{7791,7791},{7793,7793},
    {7795,7795},{7797,7797},{7799,7799},{7801,7801},{7803,7803},{7805,7805},{7807,7807},{7809,7809},{7811,7811},{7813,7813},
    {7815,7815},{7817,7817},{7819,7819},{7821,7821},{7823,7823},{7825,7825},{7827,7827},{7829,7835},{7841,7841},{7843,7843},
    {7845,7845},{7847,7847},{7849,7849},{7851,7851},{7853,7853},{7855,7855},{7857,7857},{7859,7859},{7861,7861},{7863,7863},
    {7865,7865},{7867,7867},{7869,7869},{7871,7871},{7873,7873},{7875,7875},{7877,7877},{7879,7879},{7881,7881},{7883,7883},
    {7885,7885},{7887,7887},{7889,7889},{7891,7891},{7893,7893},{7895,7895},{7897,7897},{7899,7899},{7901,7901},{7903,7903},
    {7905,7905},{7907,7907},{7909,7909},{7911,7911},{7913,7913},{7915,7915},{7917,7917},{7919,7919},{7921,7921},{7923,7923},
    {7925,7925},{7927,7927},{7929,7929},{7936,7943},{7952,7957},{7968,7975},{7984,7991},{8000,8005},{8016,8023},{8032,8039},
    {8048,8061},{8064,8116},{8118,8119},{8124,8124},{8126,8126},{8130,8132},{8134,8135},{8140,8140},{8144,8147},{8150,8151},
    {8160,8167},{8178,8180},{8182,8183},{8188,8188},{8319,8319},{8458,8458},{8462,8463},{8467,8467},{8495,8495},{8500,8500},
    {8505,8505},{64256,64262},{64275,64279},{65345,65370}
};

inline constexpr U16Range kU3Alphabetic[] = {
    {65,90},{97,122},{170,170},{181,181},{186,186},{192,214},{216,246},{248,543},{546,563},{592,685},
    {688,696},{699,705},{736,740},{750,750},{837,837},{890,890},{902,902},{904,906},{908,908},{910,929},
    {931,974},{976,983},{986,1011},{1024,1153},{1164,1220},{1223,1224},{1227,1228},{1232,1269},{1272,1273},{1329,1366},
    {1369,1369},{1377,1415},{1488,1514},{1520,1522},{1569,1594},{1601,1621},{1648,1747},{1749,1756},{1761,1768},{1773,1773},
    {1786,1788},{1808,1836},{1840,1855},{1920,1968},{2305,2307},{2309,2361},{2365,2380},{2384,2384},{2392,2403},{2433,2435},
    {2437,2444},{2447,2448},{2451,2472},{2474,2480},{2482,2482},{2486,2489},{2494,2500},{2503,2504},{2507,2508},{2519,2519},
    {2524,2525},{2527,2531},{2544,2545},{2562,2562},{2565,2570},{2575,2576},{2579,2600},{2602,2608},{2610,2611},{2613,2614},
    {2616,2617},{2622,2626},{2631,2632},{2635,2636},{2649,2652},{2654,2654},{2672,2676},{2689,2691},{2693,2699},{2701,2701},
    {2703,2705},{2707,2728},{2730,2736},{2738,2739},{2741,2745},{2749,2757},{2759,2761},{2763,2764},{2768,2768},{2784,2784},
    {2817,2819},{2821,2828},{2831,2832},{2835,2856},{2858,2864},{2866,2867},{2870,2873},{2877,2883},{2887,2888},{2891,2892},
    {2902,2903},{2908,2909},{2911,2913},{2946,2947},{2949,2954},{2958,2960},{2962,2965},{2969,2970},{2972,2972},{2974,2975},
    {2979,2980},{2984,2986},{2990,2997},{2999,3001},{3006,3010},{3014,3016},{3018,3020},{3031,3031},{3073,3075},{3077,3084},
    {3086,3088},{3090,3112},{3114,3123},{3125,3129},{3134,3140},{3142,3144},{3146,3148},{3157,3158},{3168,3169},{3202,3203},
    {3205,3212},{3214,3216},{3218,3240},{3242,3251},{3253,3257},{3262,3268},{3270,3272},{3274,3276},{3285,3286},{3294,3294},
    {3296,3297},{3330,3331},{3333,3340},{3342,3344},{3346,3368},{3370,3385},{3390,3395},{3398,3400},{3402,3404},{3415,3415},
    {3424,3425},{3458,3459},{3461,3478},{3482,3505},{3507,3515},{3517,3517},{3520,3526},{3535,3540},{3542,3542},{3544,3551},
    {3570,3571},{3585,3642},{3648,3653},{3655,3655},{3661,3661},{3713,3714},{3716,3716},{3719,3720},{3722,3722},{3725,3725},
    {3732,3735},{3737,3743},{3745,3747},{3749,3749},{3751,3751},{3754,3755},{3757,3769},{3771,3773},{3776,3780},{3789,3789},
    {3804,3805},{3840,3840},{3904,3911},{3913,3946},{3953,3969},{3976,3979},{3984,3991},{3993,4028},{4096,4129},{4131,4135},
    {4137,4138},{4140,4146},{4150,4150},{4152,4152},{4176,4185},{4256,4293},{4304,4342},{4352,4441},{4447,4514},{4520,4601},
    {4608,4614},{4616,4678},{4680,4680},{4682,4685},{4688,4694},{4696,4696},{4698,4701},{4704,4742},{4744,4744},{4746,4749},
    {4752,4782},{4784,4784},{4786,4789},{4792,4798},{4800,4800},{4802,4805},{4808,4814},{4816,4822},{4824,4846},{4848,4878},
    {4880,4880},{4882,4885},{4888,4894},{4896,4934},{4936,4954},{5024,5108},{5121,5740},{5743,5750},{5761,5786},{5792,5866},
    {6016,6088},{6176,6210},{6212,6263},{6272,6313},{7680,7835},{7840,7929},{7936,7957},{7960,7965},{7968,8005},{8008,8013},
    {8016,8023},{8025,8025},{8027,8027},{8029,8029},{8031,8061},{8064,8116},{8118,8124},{8126,8126},{8130,8132},{8134,8140},
    {8144,8147},{8150,8155},{8160,8172},{8178,8180},{8182,8188},{8319,8319},{8450,8450},{8455,8455},{8458,8467},{8469,8469},
    {8473,8477},{8484,8484},{8486,8486},{8488,8488},{8490,8493},{8495,8497},{8499,8505},{8544,8579},{12294,12295},{12321,12329},
    {12344,12346},{12353,12436},{12449,12538},{12549,12588},{12593,12686},{12704,12727},{13312,19893},{19968,40869},{40960,42124},{44032,55203},
    {63744,64045},{64256,64262},{64275,64279},{64285,64285},{64287,64296},{64298,64310},{64312,64316},{64318,64318},{64320,64321},{64323,64324},
    {64326,64433},{64467,64829},{64848,64911},{64914,64967},{65008,65019},{65136,65138},{65140,65140},{65142,65276},{65313,65338},{65345,65370},
    {65382,65391},{65393,65437},{65440,65470},{65474,65479},{65482,65487},{65490,65495},{65498,65500}
};

inline constexpr U16Range kU3Digit[] = {
    {48,57},{1632,1641},{1776,1785},{2406,2415},{2534,2543},{2662,2671},{2790,2799},{2918,2927},{3047,3055},{3174,3183},
    {3302,3311},{3430,3439},{3664,3673},{3792,3801},{3872,3881},{4160,4169},{4969,4977},{6112,6121},{6160,6169},{65296,65305}
};

inline constexpr U16Range kU3Space[] = {
    {9,13},{32,32},{133,133},{160,160},{5760,5760},{8192,8203},{8232,8233},{8239,8239},{12288,12288}
};

inline constexpr U16Range kCrtDigit[] = {
    {48,57},{178,179},{185,185},{1632,1641},{1776,1785},{1984,1993},{2406,2415},{2534,2543},{2662,2671},{2790,2799},
    {2918,2927},{3046,3055},{3174,3183},{3302,3311},{3430,3439},{3558,3567},{3664,3673},{3792,3801},{3872,3881},{4160,4169},
    {4240,4249},{6112,6121},{6160,6169},{6470,6479},{6608,6617},{6784,6793},{6800,6809},{6992,7001},{7088,7097},{7232,7241},
    {7248,7257},{42528,42537},{43216,43225},{43264,43273},{43472,43481},{43504,43513},{43600,43609},{44016,44025},{65296,65305}
};

inline constexpr U16Range kCrtSpace[] = {
    {9,13},{32,32},{133,133},{160,160},{5760,5760},{8192,8202},{8232,8233},{8239,8239},{8287,8287},{12288,12288}
};

inline constexpr U16Range kLatinVowel[] = {
    {65,65},{69,69},{73,73},{79,79},{85,85},{89,89},{97,97},{101,101},{105,105},{111,111},{117,117},{121,121},
    {159,159},{192,197},{200,207},{210,214},{216,221},{224,229},{232,239},{242,246},{248,253},{255,255}
};

inline bool isSentenceDot(uint16_t code) { return code == 0x2e || code == 0xff0e || code == 0x6d4; }
inline bool isSentenceNewline(uint16_t code) { return code == 10 || code == 11 || code == 13 || code == 0x8d; }
inline bool isSentenceTerminal(uint16_t code) {
    return code == 0x589 || code == 0x964 || code == 0x3002 || code == 0xff01 || code == 0xff1f || code == 0xff61;
}
inline bool isSentenceQuestion(uint16_t code) {
    switch (code) {
        case 0x21: case 0x3f: case 0x1c3: case 0x37e: case 0x55c: case 0x55e:
        case 0x61f: case 0x203c: case 0x2762: case 0xfe56: case 0xfe57:
            return true;
        default: return false;
    }
}
inline bool isSentenceApostrophe(uint16_t code) {
    return code == 0x27 || code == 0x2018 || code == 0x2019 || code == 0x2032 ||
           code == 0xff07 || code == 0xb4 || code == 0x60;
}
inline bool isSentenceQuote(uint16_t code) {
    switch (code) {
        case 0x22: case 0x27: case 0x91: case 0x92: case 0x93: case 0x94:
        case 0xab: case 0xbb: case 0x2018: case 0x2019: case 0x201a: case 0x201b:
        case 0x201c: case 0x201d: case 0x201e: case 0x201f: case 0x2039: case 0x203a:
            return true;
        default: return false;
    }
}
inline bool isSentenceSingleQuote(uint16_t code) {
    switch (code) {
        case 0x27: case 0x91: case 0x92: case 0x2018: case 0x2019:
        case 0x201a: case 0x201b: case 0x2039: case 0x203a:
            return true;
        default: return false;
    }
}
inline bool isSentenceDoubleQuote(uint16_t code) {
    switch (code) {
        case 0x22: case 0x93: case 0x94: case 0xab: case 0xbb:
        case 0x201c: case 0x201d: case 0x201e: case 0x201f:
            return true;
        default: return false;
    }
}
inline bool isSentenceOpenBracket(uint16_t code) {
    switch (code) {
        case 0x28: case 0x5b: case 0x7b: case 0x2018: case 0x201c: case 0x3008: case 0x300a:
        case 0x300c: case 0x300e: case 0x3010: case 0xff08: case 0xff3b: case 0xff5b: case 0xff62:
            return true;
        default: return false;
    }
}
inline bool isSentenceCloseBracket(uint16_t code) {
    switch (code) {
        case 0x29: case 0x5d: case 0x7d: case 0x2019: case 0x201d: case 0x3009: case 0x300b:
        case 0x300d: case 0x300f: case 0x3011: case 0xff09: case 0xff3d: case 0xff5d: case 0xff63:
            return true;
        default: return false;
    }
}
inline bool isSentenceDash(uint16_t code) {
    switch (code) {
        case 0x2d: case 0x2010: case 0x2012: case 0x2013: case 0x2014: case 0x2015: case 0x2212:
            return true;
        default: return false;
    }
}
inline bool isSentenceOperator(uint16_t code) {
    switch (code) {
        case 0x2b: case 0x3c: case 0x3d: case 0x3e: case 0xac: case 0xb1: case 0xd7: case 0xf7:
        case 0x2211: case 0x221a: case 0x221e: case 0x222b: case 0x2248: case 0x2260: case 0x2264: case 0x2265:
            return true;
        default: return false;
    }
}
inline bool isSentenceShape(uint16_t code) {
    switch (code) {
        case 0x2022: case 0x25a1: case 0x25aa: case 0x25ab: case 0x25ca: case 0x25cf: case 0x25e6:
            return true;
        default: return false;
    }
}
inline bool isSentenceCurrency(uint16_t code) {
    switch (code) {
        case 0x24: case 0xa2: case 0xa3: case 0xa4: case 0xa5: case 0x9f2: case 0x9f3: case 0xe3f:
        case 0x20a0: case 0x20a2: case 0x20a3: case 0x20a4: case 0x20a6: case 0x20a7: case 0x20a8:
        case 0x20a9: case 0x20aa: case 0x20ab: case 0x20ac: case 0x20ad: case 0x20ae: case 0x20af:
            return true;
        default: return false;
    }
}
inline bool isSentenceSymbol(uint16_t code) {
    switch (code) {
        case 0x23: case 0x25: case 0x26: case 0x2a: case 0x40: case 0x5c: case 0x7c: case 0xa6:
        case 0xa7: case 0xa9: case 0xae: case 0xb0: case 0xb5: case 0xb6: case 0xb7: case 0x2020:
        case 0x2021: case 0x2030: case 0x2103: case 0x2105: case 0x2106: case 0x2109: case 0x2116: case 0x2122:
            return true;
        default: return false;
    }
}
inline bool isSentenceDelimiter(uint16_t code) {
    return isSentenceSymbol(code) || isSentenceTerminal(code) || isSentenceOperator(code) ||
           isSentenceShape(code) || isSentenceCurrency(code) || isSentenceDash(code) ||
           code == 0xa1 || code == 0xbf || code == 0x2c || code == 0x2f || code == 0x3a || code == 0x3b;
}
inline int ordinaryTokenType(uint16_t code) {
    if (code == 0x2c || code == 0x2f || code == 0x3a || code == 0x3b) return 14;
    if (isSentenceOperator(code)) return 29;
    if (isSentenceShape(code)) return 28;
    if (isSentenceCurrency(code)) return 30;
    if (isSentenceDash(code)) return 32;
    if (code == 0xa1 || code == 0xbf) return 26;
    return 0;
}

} // namespace detail

// 返回 1 大写 / 2 小写 / 4 数字 / 8 空白 / 16 字母（与 nativeSentenceCharacter 一致）
inline uint8_t sentenceCharacterBits(uint16_t code) {
    if (code < 256) {
        const bool upper = (code >= 65 && code <= 90) || (code >= 0xc0 && code <= 0xd6) || (code >= 0xd8 && code <= 0xde);
        const bool lower = (code >= 97 && code <= 122) || (code >= 0xdf && code <= 0xf6) || (code >= 0xf8);
        const bool digit = (code >= 48 && code <= 57) || code == 0xb2 || code == 0xb3 || code == 0xb9 || (code >= 0xbc && code <= 0xbe);
        const bool space = (code >= 9 && code <= 13) || code == 32 || code == 0xa0;
        return uint8_t(upper) | (uint8_t(lower) << 1) | (uint8_t(digit) << 2) |
               (uint8_t(space) << 3) | (uint8_t(upper || lower) << 4);
    }
    const bool alpha = detail::inRanges(detail::kU3Alphabetic, sizeof(detail::kU3Alphabetic) / sizeof(detail::U16Range), code) ||
                       code == 0xe46 || (code >= 0xe48 && code <= 0xe4c) || code == 0xe4e;
    const bool upper = detail::inRanges(detail::kU3Upper, sizeof(detail::kU3Upper) / sizeof(detail::U16Range), code);
    const bool lower = detail::inRanges(detail::kU3Lower, sizeof(detail::kU3Lower) / sizeof(detail::U16Range), code);
    const bool digit = detail::inRanges(detail::kU3Digit, sizeof(detail::kU3Digit) / sizeof(detail::U16Range), code);
    const bool space = detail::inRanges(detail::kU3Space, sizeof(detail::kU3Space) / sizeof(detail::U16Range), code);
    return uint8_t(upper) | (uint8_t(lower) << 1) | (uint8_t(digit) << 2) |
           (uint8_t(space) << 3) | (uint8_t(alpha) << 4);
}

inline bool isSentenceCrtDigit(uint16_t code) {
    return detail::inRanges(detail::kCrtDigit, sizeof(detail::kCrtDigit) / sizeof(detail::U16Range), code);
}

inline bool isSentenceCrtSpace(uint16_t code) {
    return detail::inRanges(detail::kCrtSpace, sizeof(detail::kCrtSpace) / sizeof(detail::U16Range), code);
}

// 原 1b5eb4 表情预识别
inline size_t matchSentenceEmoticon(std::u16string_view text, size_t index = 0) {
    require(!text.empty() && text.size() <= 65536 && index < text.size(), "原句子表情识别输入无效");
    size_t remaining = text.size() - index;
    uint16_t current = text[index];
    size_t cursor = index + 1;
    const auto isAsciiDigit = [](uint16_t c) { return c >= 48 && c <= 57; };
    const auto isAlpha = [](uint16_t c) { return (sentenceCharacterBits(c) & 16) != 0; };
    const auto isAlnum = [](uint16_t c) { return (sentenceCharacterBits(c) & 20) != 0; };
    constexpr uint64_t kMouthMask = 0x10008210500081ULL;

    if (remaining < 3 || current != 0x3a) {
        if (current == 0x3e || current == 0x7d) {
            --remaining;
            if (!remaining) return 0;
            current = text[cursor++];
        }
        if (remaining > 2 && current == 0x38 && text[cursor] == 0x2f && isAsciiDigit(text[cursor + 1])) return 0;
        if (current != 0x3a && current != 0x3b && current != 0x38 && current != 0x25) return 0;
    } else {
        const uint16_t next = text[cursor], third = text[cursor + 1];
        if (next == 0x2f && third == 0x2f) return 0;
        if (isAsciiDigit(next) && isAsciiDigit(third)) return 0;
        if (next == 0x5c && isAlnum(third)) return 0;
    }
    size_t left = remaining - 1;
    if (!left) return 0;
    uint16_t mouth = text[cursor++];
    if (mouth == 0x2d || mouth == 0x5e) {
        left = remaining - 2;
        if (!left) return 0;
        mouth = text[cursor++];
    }
    const bool masked = mouth >= 0x28 && mouth <= 0x5c && ((kMouthMask >> (mouth - 0x28)) & 1ULL) != 0;
    if (!masked && mouth != 0x6f && mouth != 0x7c &&
        !((mouth == 0x30 || mouth == 0x29) && text[cursor - 2] != 0x38)) {
        return 0;
    }
    size_t matched = cursor - index;
    uint16_t lookahead = mouth;
    if ((mouth == 0x28 || mouth == 0x29) && --left != 0) {
        lookahead = text[cursor++];
        if (lookahead == mouth) ++matched;
    }
    if (isAlpha(lookahead) && left != 1 && cursor < text.size() && isAlnum(text[cursor])) return 0;
    return matched;
}

// 原句子特殊词表资源（12 组，晓晓仅 groups[9] entries 与 groups[11] alternatives 非空）
struct SentenceSpecialResource {
    std::array<std::vector<std::u16string>, 12> groups;
    const std::vector<std::u16string>& entries() const { return groups[9]; }
    const std::vector<std::u16string>& alternatives() const { return groups[11]; }

    static SentenceSpecialResource parse(const ResourceSlice& bytes) {
        require(bytes && bytes.size >= 52 && bytes.size <= 1024 * 1024 && bytes.u32(0) == 12,
                "原句子特殊词资源无效");
        std::array<uint32_t, 12> counts{};
        uint64_t total = 0;
        for (size_t i = 0; i < 12; ++i) {
            counts[i] = bytes.u32(4 + i * 4);
            require(counts[i] <= 65535, "原句子特殊词组过大");
            total += counts[i];
        }
        const size_t strings = 52 + size_t(total) * 4;
        require(total <= 65535 && strings <= bytes.size && ((bytes.size - strings) % 2) == 0,
                "原句子特殊词字符串池无效");
        SentenceSpecialResource out;
        size_t slot = 0;
        for (size_t g = 0; g < 12; ++g) {
            out.groups[g].reserve(counts[g]);
            for (uint32_t i = 0; i < counts[g]; ++i) {
                const uint32_t offset = bytes.u32(52 + slot++ * 4);
                require((offset % 2) == 0 && offset < bytes.size - strings, "原句子特殊词偏移无效");
                size_t end = strings + offset;
                while (end + 2 <= bytes.size && bytes.u16(end) != 0 && end - (strings + offset) <= 512) end += 2;
                require(end + 2 <= bytes.size && end - (strings + offset) <= 512, "原句子特殊词终止无效");
                std::u16string text = bytes.utf16(strings + offset, end - (strings + offset));
                require(!text.empty() && (out.groups[g].empty() || out.groups[g].back() < text),
                        "原句子特殊词排序无效");
                out.groups[g].push_back(std::move(text));
            }
        }
        return out;
    }

    static SentenceSpecialResource load(const LanguageResources& container) {
        const auto slice = container.find("14b07ae6f6655e4e9c1e2e3a06e9b212", "8087f21dbf143044b0314c275c000bf3");
        require(bool(slice), "晓晓原句子特殊词资源缺失");
        return parse(slice);
    }
};

// 原 1ee684 码点属性表（只读 mmap 二分查表，不把全部字符串复制进内存）
class SentenceUnicodeResource {
    ResourceSlice slice_;
    uint32_t count_ = 0;
public:
    SentenceUnicodeResource() = default;
    explicit SentenceUnicodeResource(const ResourceSlice& bytes) : slice_(bytes) {
        require(bytes && bytes.size >= 4 && bytes.size <= 2 * 1024 * 1024, "原句子Unicode资源无效");
        count_ = bytes.u32(0);
        const size_t pool = 4 + size_t(count_) * 16;
        require(count_ <= 65536 && pool <= bytes.size && ((bytes.size - pool) % 2) == 0,
                "原句子Unicode资源长度无效");
    }
    static SentenceUnicodeResource load(const LanguageResources& container) {
        const auto slice = container.find("0af5e4f6b88354478cc9d1f772268bf8", "a3a5b9802aa8204f885e5ca16aa05005", 2 * 1024 * 1024);
        require(bool(slice), "晓晓原句子Unicode资源缺失");
        return SentenceUnicodeResource(slice);
    }
    uint32_t count() const { return count_; }
    std::optional<uint16_t> queryFlags(uint32_t code) const {
        if (count_ == 0) return std::nullopt;
        size_t lo = 0, hi = count_;
        while (lo < hi) {
            const size_t mid = lo + (hi - lo) / 2;
            const uint32_t key = slice_.u32(4 + mid * 16);
            if (code < key) hi = mid;
            else if (code > key) lo = mid + 1;
            else return slice_.u16(4 + mid * 16 + 4);
        }
        return std::nullopt;
    }
    bool isVowel(uint16_t code) const {
        const auto f = queryFlags(code);
        return f.has_value() && ((*f & 1) != 0);
    }
};

// 原句子特殊词表二分匹配（与 native_sentence_special.mjs 完全一致）
inline size_t matchSentenceSpecial(std::u16string_view text, const SentenceSpecialResource& special, size_t minPrefix = 1) {
    require(!text.empty() && text.size() <= 65536 && minPrefix <= 128, "原句子特殊词匹配输入无效");
    const auto isAlnum = [](uint16_t c) { return (sentenceCharacterBits(c) & 20) != 0; };
    struct Found { size_t value; bool scanned; };
    const auto baseMatch = [&](std::u16string_view sv, const std::vector<std::u16string>& entries, size_t minP) -> Found {
        int64_t lower = 0, upper = int64_t(entries.size()) - 1;
        while (true) {
            int64_t resume = 0, savedUpper = -1, low = lower;
            while (low <= upper) {
                const int64_t mid = (upper + low) / 2;
                const std::u16string& entry = entries[size_t(mid)];
                size_t matched = 0;
                int order = 0;
                while (matched < sv.size() && matched < entry.size()) {
                    const int diff = int(sv[matched]) - int(entry[matched]);
                    if (diff != 0) { order = diff; break; }
                    ++matched;
                }
                if (order < 0) { upper = mid - 1; continue; }
                if (order > 0) {
                    const uint16_t next = sv[matched];
                    if (savedUpper == -1 && matched >= minP && next != 0x5f && !isAlnum(next)) {
                        savedUpper = mid - 1;
                        resume = low;
                    }
                    low = mid + 1;
                    continue;
                }
                if (matched == sv.size()) {
                    if (matched == entry.size()) return {matched, false};
                    upper = mid - 1;
                    continue;
                }
                if (matched < minP) { low = mid + 1; continue; }
                int64_t at = mid;
                size_t result = 0;
                while (at <= upper) {
                    const uint16_t next = sv[matched];
                    if (next != 0x5f && !isAlnum(next)) result = matched;
                    if (at == upper) break;
                    ++at;
                    const std::u16string& following = entries[size_t(at)];
                    matched = 0;
                    while (matched < sv.size() && matched < following.size() && sv[matched] == following[matched]) ++matched;
                    if (matched == following.size()) {
                        if (matched == sv.size()) { result = matched; break; }
                    } else if (matched == sv.size() || sv[matched] <= following[matched]) {
                        break;
                    }
                }
                return {result, true};
            }
            upper = savedUpper;
            lower = resume;
            if (lower > upper) return {0, false};
        }
    };
    const Found found = baseMatch(text, special.entries(), minPrefix);
    size_t result = found.value;
    if (found.scanned && !special.alternatives().empty() && text.size() >= result + 3 && text[result] == 0x28) {
        const size_t inner = baseMatch(text.substr(result + 1, text.size() - result - 2), special.alternatives(), 1).value;
        if (inner && text[result + inner + 1] == 0x29) result += inner + 2;
    }
    return result;
}

// 原 1b6650 缩写识别（晓晓语言 2052，额外词表为空）
struct AbbreviationResult { bool matched = false; bool caps = false; };

inline AbbreviationResult prepareSentenceAbbreviation(std::u16string_view text, const SentenceUnicodeResource& unicode) {
    require(text.size() <= 500, "原缩写输入超长");
    size_t first = 0;
    const auto skipDigits = [&]() {
        while (first < text.size()) {
            const uint8_t bits = sentenceCharacterBits(text[first]);
            if ((bits & 16) || !(bits & 20)) break;
            ++first;
        }
    };
    skipDigits();
    if (first + 1 < text.size() && (text[first] == u',' || text[first] == u'.')) {
        ++first;
        skipDigits();
    }
    const std::u16string_view word = text.substr(first);
    const size_t length = word.size();
    if ((first != 0 && length <= 2) || length >= 128) return {false, false};
    if (length >= 3 && (sentenceCharacterBits(word[0]) & 1)) {
        bool vowel = false, lower = false;
        for (size_t i = 0; i < length; ++i) {
            const uint16_t code = word[i];
            if (!vowel) {
                if (code < 256) vowel = detail::inRanges(detail::kLatinVowel, sizeof(detail::kLatinVowel) / sizeof(detail::U16Range), code);
                else vowel = unicode.isVowel(code);
            }
            if (sentenceCharacterBits(code) & 2) lower = true;
        }
        if (!vowel && lower) return {true, false};
    }
    if (length <= 3 || (length % 2) != 0) return {false, false};
    bool caps = true;
    for (size_t i = 0; i < length; ++i) {
        const uint16_t code = word[i];
        const uint8_t bits = sentenceCharacterBits(code);
        if (i % 2) {
            if (!detail::isSentenceDot(code)) return {false, false};
            continue;
        }
        if (!(bits & 16)) return {false, false};
        if (!(bits & 1)) caps = false;
    }
    return {true, caps};
}

// 句子词元结构
struct SentenceToken {
    int status = 0;
    int type = 0;
    size_t start = 0;
    size_t length = 0;
    uint32_t attribute = 0;
    int flags = 0;
    size_t end = 0;
};

struct SentenceCaseState { int upper = 0; int lower = 0; };

// 原 1b7018 mode=0 词内状态机
inline SentenceToken scanSentenceWord(std::u16string_view text, size_t start,
                                      const SentenceSpecialResource& special,
                                      const SentenceUnicodeResource& unicode,
                                      SentenceCaseState& caseState) {
    size_t cursor = start, groupStart = start, fallbackIndex = start, lastApostrophe = start, bracketStart = 0;
    uint32_t attribute = 0;
    int status = 0, type = 3, state = 0;
    size_t steps = 0;
    bool complete = false, specialTried = false;
    size_t limit = text.find(char16_t(0), start);
    if (limit == std::u16string_view::npos) limit = text.size();
    const auto codeAt = [&](size_t idx) -> uint16_t { return idx < limit ? text[idx] : 0; };
    const auto wordChar = [](uint16_t c) -> bool {
        return (((sentenceCharacterBits(c) & 20) != 0) && c != 0xe800 && c != 0xe801) || c == 0xad || c == 0x5f;
    };
    const auto observe = [&](uint8_t bits) {
        if (!caseState.upper && (bits & 1)) caseState.upper = 1;
        else if (!caseState.lower && (bits & 2)) caseState.lower = 1;
    };
    const auto remember = [&]() { if (fallbackIndex == groupStart) fallbackIndex = cursor; };
    const auto enterApostrophe = [&]() {
        remember();
        attribute |= 4;
        lastApostrophe = cursor++;
        state = 40;
    };
    const auto finishDot = [&]() {
        const auto res = prepareSentenceAbbreviation(text.substr(groupStart, cursor - groupStart), unicode);
        if (res.matched) {
            if (res.caps) attribute |= 8;
            type = 5;
            complete = true;
            return;
        }
        if (groupStart < fallbackIndex) {
            size_t at = fallbackIndex;
            if (!detail::isSentenceDash(codeAt(at))) {
                at = cursor;
                do { --at; } while (at > fallbackIndex && !detail::isSentenceDash(codeAt(at)));
            }
            if (detail::isSentenceDash(codeAt(at)) &&
                prepareSentenceAbbreviation(text.substr(at + 1, cursor - (at + 1)), unicode).matched) {
                complete = true;
                return;
            }
        }
        --cursor;
        complete = true;
    };

    while (!complete && cursor < 500) {
        require(++steps <= text.size() * 6 + 32, "原词内扫描步数超限");
        const uint16_t code = codeAt(cursor);
        const uint8_t bits = sentenceCharacterBits(code);
        const uint16_t following = codeAt(cursor + 1);
        if (detail::isSentenceTerminal(code) ||
            (code >= 0xd800 && code <= 0xdbff && following >= 0xdc00 && following <= 0xdfff)) break;
        const bool punctuation = !(bits & 20) && code != 0x5f &&
            (detail::isSentenceDelimiter(code) || code == 0x21 || code == 0x27 || code == 0x2d ||
             code == 0x2e || code == 0x60 || detail::isSentenceApostrophe(code) || detail::isSentenceDot(code));
        if (punctuation) {
            if (!specialTried && cursor < limit && !detail::isSentenceQuote(code)) {
                specialTried = true;
                const size_t minP = cursor - groupStart + 1;
                const size_t len = (groupStart < limit && minP <= 128)
                    ? matchSentenceSpecial(text.substr(groupStart, limit - groupStart), special, minP)
                    : 0;
                if (len) { attribute |= 0x41; cursor = groupStart + len; break; }
            }
            if (!detail::isSentenceApostrophe(code) && !detail::isSentenceDot(code)) remember();
        }
        switch (state) {
            case 0:
                if (bits & 4) { attribute |= 2; ++cursor; state = 60; break; }
                if (bits & 16) { attribute |= 1; observe(bits); }
                ++cursor; state = 10; break;
            case 10:
                if (detail::isSentenceDot(code)) { remember(); ++cursor; state = 20; break; }
                if (detail::isSentenceApostrophe(code)) { enterApostrophe(); break; }
                if ((((bits & 20) != 0) && code != 0xe800 && code != 0xe801) ||
                    code == 0x5f || code == 0xad || code == 0x2010 || code == 0x2011) {
                    if (bits & 16) { attribute |= 1; observe(bits); }
                    if (bits & 4) attribute |= 2;
                    ++cursor; break;
                }
                state = (code == 0x28) ? 70 : -1;
                complete = (state < 0);
                break;
            case 20:
                if (((bits & 20) != 0) && code != 0xe800 && code != 0xe801) { observe(bits); ++cursor; state = 30; break; }
                if (code == 0x2d) {
                    const auto res = prepareSentenceAbbreviation(text.substr(groupStart, cursor - groupStart), unicode);
                    if (res.matched) { if (res.caps) attribute |= 8; fallbackIndex = cursor; }
                    ++cursor; state = 30; break;
                }
                if (detail::isSentenceApostrophe(code)) { enterApostrophe(); break; }
                state = 50; break;
            case 30:
                if (detail::isSentenceDot(code)) { ++cursor; state = 20; break; }
                if (detail::isSentenceApostrophe(code)) {
                    if (!(attribute & 4)) { complete = true; break; }
                    lastApostrophe = cursor++; state = 40; break;
                }
                if (bits & 4) { attribute |= 2; ++cursor; break; }
                if (wordChar(code)) { observe(bits); ++cursor; break; }
                if (code == 0x2d) { remember(); ++cursor; break; }
                state = (code == 0x28) ? 70 : -1;
                complete = (state < 0);
                break;
            case 40:
                if (wordChar(code)) {
                    if (bits & 16) { attribute |= 1; observe(bits); }
                    if (bits & 4) attribute |= 2;
                    ++cursor; break;
                }
                if (code == 0x2d) { remember(); ++cursor; break; }
                if (detail::isSentenceApostrophe(code)) {
                    if (cursor > 0 && (sentenceCharacterBits(codeAt(cursor - 1)) & 16)) { ++cursor; break; }
                    complete = true; break;
                }
                if (detail::isSentenceDot(code)) {
                    if (cursor < limit && cursor > 0 && wordChar(codeAt(cursor - 1)) && wordChar(following)) {
                        groupStart = lastApostrophe + 1;
                        cursor = groupStart;
                        state = 10;
                        break;
                    }
                    complete = true; break;
                }
                if (cursor >= 2) {
                    const uint16_t p1 = codeAt(cursor - 1);
                    if ((p1 == 0x27 || p1 == 0x92 || p1 == 0x2019 || p1 == 0x201a || p1 == 0x203a) &&
                        detail::isSentenceDot(codeAt(cursor - 2))) {
                        --cursor; state = 50; break;
                    }
                }
                state = (code == 0x28) ? 70 : -1;
                complete = (state < 0);
                break;
            case 50:
                finishDot();
                break;
            case 60:
                if (bits & 4) { ++cursor; break; }
                if (detail::isSentenceDot(code) || code == 0x2c || code == 0x2d || code == 0x3a) {
                    remember(); ++cursor; state = 61; break;
                }
                state = 66; break;
            case 61:
                if (bits & 4) { ++cursor; state = 60; break; }
                if (detail::isSentenceDot(code) && cursor > 0 && detail::isSentenceDot(codeAt(cursor - 1))) {
                    ++cursor; break;
                }
                --cursor; state = 66; break;
            case 66:
                if ((bits & 16) || code == 0x5f) { attribute |= 1; observe(bits); ++cursor; state = 10; break; }
                if (detail::isSentenceApostrophe(code)) { remember(); ++cursor; state = 40; break; }
                if (detail::isSentenceDot(code)) { ++cursor; status = 1; type = 4; complete = true; break; }
                state = (code == 0x28) ? 70 : -1;
                complete = (state < 0);
                break;
            case 70:
                ++cursor; bracketStart = cursor; state = 71; break;
            case 71:
                if (bits & 16) { observe(bits); ++cursor; break; }
                if (code == 0x29 && cursor > bracketStart) {
                    const std::u16string_view cand = text.substr(bracketStart, cursor - bracketStart);
                    const auto& alts = special.alternatives();
                    const auto it = std::lower_bound(alts.begin(), alts.end(), cand,
                        [](const std::u16string& a, std::u16string_view b) { return std::u16string_view(a) < b; });
                    if (it != alts.end() && std::u16string_view(*it) == cand) {
                        ++cursor;
                    } else {
                        cursor = bracketStart - 1;
                    }
                } else {
                    cursor = bracketStart - 1;
                }
                complete = true; break;
            default:
                throw std::runtime_error("原词内扫描状态无效");
        }
    }
    const int flags = cursor >= 500 ? 1 : 0;
    while (cursor > start && codeAt(cursor - 1) == 0x5f) --cursor;
    if (groupStart > start) type = 3;
    if (type == 3) {
        if (fallbackIndex > start && fallbackIndex < cursor) {
            size_t len = 0;
            if (!(attribute & 0x40)) {
                const std::u16string_view span = text.substr(start, cursor - start);
                len = span.size() <= 128 ? matchSentenceSpecial(span, special, span.size()) : 0;
                if (len) attribute |= 0x40;
            }
            status = len ? 0 : 1;
        }
        if (attribute & 4) status |= 2;
    }
    require(cursor > start, "原词内扫描未推进");
    return {status, type, start, cursor - start, attribute, flags, cursor};
}

// 原 1b7018 词元状态机（mode=0, groupBrackets=true）
inline SentenceToken projectSentenceTokenMachine(std::u16string_view text, size_t index,
                                                 const SentenceSpecialResource& special,
                                                 const SentenceUnicodeResource& unicode,
                                                 SentenceCaseState& caseState,
                                                 bool groupBrackets = true) {
    require(text.size() <= 65536 && index <= text.size(), "原词元状态机输入无效");
    const auto mk = [](size_t st, size_t len, int tp, uint32_t attr = 0, int fl = 0) -> SentenceToken {
        return {0, tp, st, len, attr, fl, st + len};
    };
    if (index == text.size()) return mk(index, 0, 17);
    const uint16_t code = text[index];
    if (code == 0) return {0, 15, index, 1, 0, 0, index};
    if (index >= 500) return {0, 15, index, 0, 0, 1, index};
    const uint16_t low = index + 1 < text.size() ? text[index + 1] : 0;
    if (code >= 0xd800 && code <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) return mk(index, 2, 3);
    if (detail::isSentenceNewline(code)) {
        const bool paired = (code == 13 && (low == 10 || low == 0x8d)) ||
                            ((code == 10 || code == 0x8d) && low == 13);
        return mk(index, paired ? 2 : 1, 16);
    }
    size_t nullAt = text.find(char16_t(0), index);
    const std::u16string_view suffix = text.substr(index, (nullAt == std::u16string_view::npos ? text.size() : nullAt) - index);
    const size_t emoticon = !suffix.empty() ? matchSentenceEmoticon(suffix) : 0;
    if (emoticon) return mk(index, emoticon, 18);
    const uint8_t bits = sentenceCharacterBits(code);
    const bool alnum = (bits & 20) != 0;
    const bool space = (bits & 8) != 0;
    if (!alnum && !space && !detail::isSentenceQuote(code) && text.size() - index > 1) {
        const size_t len = matchSentenceSpecial(suffix, special, 1);
        if (len) return mk(index, len, 3, 0x41);
    }
    if (code == 0x2026) return mk(index, 1, 8);
    if (detail::isSentenceQuestion(code)) return mk(index, 1, 12);
    if (detail::isSentenceTerminal(code)) return mk(index, 1, 19);
    if (isSentenceSpace(code)) {
        size_t end = index + 1;
        while (end < text.size() && !detail::isSentenceNewline(text[end]) && isSentenceSpace(text[end])) ++end;
        return mk(index, end - index, 1);
    }
    if (code == 0xe800 || code == 0xe801) {
        size_t end = index + 1;
        while (end < text.size() && (text[end] == 0xe800 || text[end] == 0xe801)) ++end;
        return mk(index, end - index, 2);
    }
    if (groupBrackets && (detail::isSentenceOpenBracket(code) || detail::isSentenceCloseBracket(code))) {
        return mk(index, 1, detail::isSentenceOpenBracket(code) ? 10 : 11, detail::isSentenceQuote(code) ? 32 : 16);
    }
    if (detail::isSentenceApostrophe(code)) {
        const size_t len = matchSentenceSpecial(suffix, special, 1);
        return mk(index, len ? len : 1, detail::isSentenceQuote(code) ? 13 : 31, len ? 0x45 : 4);
    }
    if (detail::isSentenceQuote(code)) return mk(index, 1, 13);
    if (detail::isSentenceDot(code)) {
        // 原 1b917e 四状态点串扫描
        size_t cursor = index + 1, fallbackEnd = cursor;
        int st = 1;
        for (size_t steps = 0; steps <= text.size() * 2 + 8; ++steps) {
            const uint16_t c = cursor < text.size() ? text[cursor] : 0;
            const bool sp = (sentenceCharacterBits(c) & 8) != 0;
            if (st == 1) {
                if (sp) { ++cursor; st = 3; continue; }
                if (detail::isSentenceDot(c)) { ++cursor; st = 2; continue; }
                break;
            } else if (st == 2) {
                if (cursor - index >= 3) { fallbackEnd = cursor; break; }
                if (detail::isSentenceDot(c)) { ++cursor; continue; }
                fallbackEnd = cursor; break;
            } else if (st == 3) {
                if (detail::isSentenceDot(c)) { ++cursor; st = 4; continue; }
                break;
            } else {
                const size_t half = (cursor - index) >> 1;
                if (half == 2 || half == 4 || half == 6) {
                    fallbackEnd = cursor;
                    if (half == 6) break;
                }
                if (sp) { ++cursor; st = 3; continue; }
                break;
            }
        }
        const size_t len = fallbackEnd - index;
        return mk(index, len, len <= 2 ? 12 : (len == 3 ? 8 : 9));
    }
    if (const int ord = detail::ordinaryTokenType(code); ord != 0) return mk(index, 1, ord);
    if (detail::isSentenceSymbol(code)) return mk(index, 1, 27, code == 0xa7 ? 128 : 0);
    if (alnum) return scanSentenceWord(text, index, special, unicode, caseState);
    const int tp = (code == 0x2024 || code == 0x2025 || code == 0x203d) ? 12 : 15;
    return mk(index, 1, tp);
}

// 晓晓句界语言资源包（2052）
struct SentenceLanguage {
    SentenceSpecialResource special;
    SentenceUnicodeResource unicode;

    static SentenceLanguage load(const LanguageResources& zhContainer) {
        SentenceLanguage lang{SentenceSpecialResource::load(zhContainer), SentenceUnicodeResource::load(zhContainer)};
        for (size_t i = 0; i < 12; ++i) {
            if (i != 9 && i != 11) require(lang.special.groups[i].empty(), "晓晓原句界语言资源存在未覆盖词表");
        }
        return lang;
    }
};

struct SentenceScanResult {
    int status = 1;
    size_t length = 0;
    int flag = 0;
    size_t scannerOffset = 0;
    int flag310 = 0;
    int flag314 = 0;
};

// 原 1bbf28 / 148680 句子扫描器（跨段持久括号栈与 8 槽引号计数）
class SentenceScanner {
    struct BracketEntry { uint16_t code; size_t start; };
    struct Brackets { bool failed = false; std::vector<BracketEntry> stack; };
    struct Snapshot {
        size_t index = 0;
        SentenceToken current, previous, previous2;
        int words = 0, wordUnits = 0, units = 0;
        std::array<int, 8> quote{};
        std::vector<BracketEntry> stack;
        bool bracketFailed = false;
        size_t queueLength = 0;
    };

    const SentenceLanguage* lang_ = nullptr;
    Brackets brackets_;
    std::array<int, 8> quote_{};
    size_t lastOffset_ = 0;
    int lastFlag310_ = 0;
    int lastFlag314_ = 0;

    static bool isWordType(int t) { return t >= 3 && t <= 7; }
    static bool isSpaceType(int t) { return t == 1 || t == 2; }
    static std::u16string lowerAscii(std::u16string_view sv) {
        std::u16string out(sv);
        for (char16_t& c : out) if (c >= u'A' && c <= u'Z') c = char16_t(c + 32);
        return out;
    }

    struct State {
        std::u16string_view text;
        const SentenceLanguage* lang;
        Brackets* brackets;
        std::array<int, 8>* quote;
        size_t index = 0;
        SentenceToken current, previous, previous2;
        int kind = 0, prevKind = 0;
        std::vector<SentenceToken> queue;
        int words = 0, wordUnits = 0, units = 0;
        int semicolonWords = 0, semicolon = 0;
        int flag310 = 0, flag314 = 0;
        int closing = 0, colon = 0, dotted = 0;
        size_t spacePosition = 0;
        SentenceCaseState caseState;

        uint16_t code(size_t at) const { return at < text.size() ? text[at] : 0; }
        uint16_t first(const SentenceToken& tok) const { return code(tok.start); }
        std::u16string_view view(const SentenceToken& tok) const {
            return tok.start <= text.size() ? text.substr(tok.start, std::min(tok.length, text.size() - tok.start)) : std::u16string_view{};
        }
        uint8_t bits(const SentenceToken& tok) const { return sentenceCharacterBits(first(tok)); }
        bool numeric(const SentenceToken& tok) const {
            return tok.type == 4 || (tok.type == 3 && isSentenceCrtDigit(first(tok)));
        }
        bool stopped() const { return current.flags != 0 || (current.length == 1 && first(current) == 0); }

        void advance() {
            previous2 = previous;
            previous = current;
            prevKind = previous.type;
            current = projectSentenceTokenMachine(text, index, lang->special, lang->unicode, caseState, true);
            index = current.end;
            kind = current.type;
            if (!stopped()) {
                if (isWordType(kind)) {
                    ++words;
                    wordUnits += int(current.length);
                    if (semicolon) ++semicolonWords;
                }
                if (kind == 12 || kind == 18 || (isWordType(kind) && semicolon)) semicolon = 0;
                if (kind == 14 && first(current) == 0x3b) semicolon = 1;
                if (kind == 16) flag314 = 1;
                if (!isSpaceType(kind) && kind != 16) units += int(current.length);
            }
            queue.push_back(current);
        }

        void bracket(const SentenceToken& tok) {
            if (brackets->failed) return;
            static constexpr std::array<std::pair<uint16_t, uint16_t>, 14> kPairs = {{
                {0x28,0x29},{0x7b,0x7d},{0x5b,0x5d},{0x2018,0x2019},{0x201c,0x201d},
                {0x300c,0x300d},{0x300e,0x300f},{0x3010,0x3011},{0x300a,0x300b},{0x3008,0x3009},
                {0xff08,0xff09},{0xff5b,0xff5d},{0xff3b,0xff3d},{0xff62,0xff63}
            }};
            const uint16_t c = first(tok);
            for (const auto& p : kPairs) {
                if (c == p.first) {
                    if (brackets->stack.size() >= 50) { brackets->failed = true; return; }
                    brackets->stack.push_back({c, tok.start});
                    return;
                }
                if (c == p.second) {
                    if (!brackets->stack.empty()) brackets->stack.pop_back();
                    return;
                }
            }
        }

        void quoteAdjust(const SentenceToken& tok, bool open, bool inside = false, bool isNum = false) {
            uint16_t c = first(tok);
            auto& q = *quote;
            if (c == 0xab || c == 0xbb) {
                if (c == 0xab) { if (q[4] == 0) q[7] = int(tok.start); ++q[4]; }
                else --q[4];
                return;
            }
            if (tok.type != 13 && tok.length > 0) c = code(tok.start + tok.length - 1);
            if (detail::isSentenceDoubleQuote(c)) {
                if (open) { if (q[0] == 0) q[6] = int(tok.start); ++q[0]; }
                else --q[0];
                return;
            }
            if (detail::isSentenceSingleQuote(c)) {
                if (inside) { ++q[2]; return; }
                if (open) {
                    if (q[1] == 0) q[5] = int(tok.start);
                    if (isNum) ++q[3];
                    ++q[1];
                } else --q[1];
            }
        }

        void normalizeQuotes() {
            auto& q = *quote;
            if (q[0] < 0) { q[0] = 0; q[6] = 0; }
            if (q[4] < 0) { q[4] = 0; q[7] = 0; }
            if (q[1] < 0) { q[1] = q[2] = q[3] = q[5] = 0; }
        }

        bool wordQuote() {
            if (current.length == 0) return false;
            const uint16_t last = code(current.start + current.length - 1);
            if (!detail::isSentenceSingleQuote(last)) return false;
            const uint16_t prev = current.length > 1 ? code(current.start + current.length - 2) : 0;
            const bool possessive = current.length > 1 && (prev == 0x53 || prev == 0x73);
            quoteAdjust(current, false, possessive);
            return true;
        }

        Snapshot save() const {
            return {index, current, previous, previous2, words, wordUnits, units,
                    *quote, brackets->stack, brackets->failed, queue.size()};
        }
        void restore(const Snapshot& snap) {
            index = snap.index; words = snap.words; wordUnits = snap.wordUnits; units = snap.units;
            current = snap.current; previous = snap.previous; previous2 = snap.previous2;
            *quote = snap.quote; brackets->stack = snap.stack; brackets->failed = snap.bracketFailed;
            queue.resize(snap.queueLength);
            kind = current.type; prevKind = previous.type;
        }

        std::tuple<size_t, int, int> finalize() {
            if (kind == 16) advance();
            size_t offset = current.start;
            if (current.flags && offset == 0) offset = current.length;
            while (offset > 0 && isSentenceSpace(code(offset - 1))) --offset;
            if (!(current.length == 1 && first(current) == 0) && !(current.flags && current.start == 0)) {
                if (!isSpaceType(kind) && kind != 16) {
                    if (isWordType(kind)) { wordUnits -= int(current.length); --words; }
                    units -= int(current.length);
                }
            }
            return {offset, flag310, flag314};
        }
    };

    static int scanStart(State& s) {
        int state = 0;
        std::optional<Snapshot> snap;
        const auto isRoman = [](std::u16string_view sv) {
            for (char16_t c : sv) {
                switch (c) {
                    case u'i': case u'I': case u'v': case u'V': case u'x': case u'X':
                    case u'l': case u'L': case u'c': case u'C': case u'd': case u'D':
                    case u'm': case u'M': break;
                    default: return false;
                }
            }
            return true;
        };
        for (int steps = 0; steps < 4096; ++steps) {
            if (s.stopped()) return -7;
            const int kind = s.kind;
            if (kind == 19) {
                if (snap.has_value() && !s.brackets->failed && !s.brackets->stack.empty()) {
                    s.restore(*snap);
                    return -2;
                }
                return -6;
            }
            switch (state) {
                case 0:
                    if (isSpaceType(kind)) { s.advance(); break; }
                    if (kind == 10) { s.bracket(s.current); state = 10; s.advance(); break; }
                    if (kind == 13) { s.quoteAdjust(s.current, true); s.advance(); break; }
                    state = 50; break;
                case 10:
                    if (isSpaceType(kind)) { s.advance(); break; }
                    if (kind == 10 || kind == 11) { s.bracket(s.current); s.advance(); break; }
                    state = 50; break;
                case 50: {
                    if (isSpaceType(kind)) { s.advance(); break; }
                    if (kind == 3) {
                        const auto v = s.view(s.current);
                        const bool hasDot = v.size() > 1 && v.substr(1).find(u'.') != std::u16string_view::npos;
                        if (v.size() > 1 && !isSentenceCrtDigit(s.first(s.current)) && !hasDot && !isRoman(v)) return -2;
                        if (s.colon && s.current.length != 1) return -2;
                        snap = s.save(); state = 60; s.advance(); break;
                    }
                    if (kind == 4) {
                        if (s.colon && s.current.length > 2) return -2;
                        state = 70; s.advance(); break;
                    }
                    return -2;
                }
                case 60:
                    if (isSpaceType(kind)) { state = 90; s.advance(); break; }
                    if (kind == 11) { s.bracket(s.current); state = 70; s.advance(); break; }
                    if (kind == 12 && s.first(s.current) == 0x2e) { state = 70; s.advance(); break; }
                    state = 80; break;
                case 70:
                    if (isSpaceType(kind)) { s.spacePosition = s.current.start; s.advance(); return -2; }
                    if (kind == 11) { s.bracket(s.current); s.advance(); break; }
                    if (kind == 12) { if (s.first(s.current) != 0x2e) state = 80; else s.advance(); break; }
                    state = 80; break;
                case 80:
                    if (snap.has_value()) s.restore(*snap);
                    return -2;
                case 90:
                    if (kind == 11) { s.bracket(s.current); state = 70; s.advance(); break; }
                    state = 80; break;
                default:
                    throw std::runtime_error("原句首状态无效");
            }
        }
        throw std::runtime_error("原句首扫描未收敛");
    }

    static int scanBody(State& s) {
        int state = 0;
        size_t quoteAnchor = 0;
        for (int steps = 0; steps < 4096; ++steps) {
            if (s.stopped()) return -7;
            const int kind = s.kind;
            SentenceToken& token = s.current;
            SentenceToken& previous = s.previous;
            const SentenceToken& previous2 = s.previous2;
            switch (state) {
                case 0:
                    if (isSpaceType(kind)) { state = 90; s.advance(); break; }
                    if (isWordType(kind)) {
                        s.flag310 = 0; s.closing = 0;
                        if (s.wordQuote()) s.normalizeQuotes();
                        if (kind == 3) { state = token.length == 1 ? 10 : ((token.length % 2) ? 15 : 0); s.advance(); break; }
                        if (kind == 4) { s.advance(); return -3; }
                        if (kind == 5 && previous.type == 0) {
                            const auto lo = lowerAscii(s.view(token));
                            if (lo == u"ps." || lo == u"p.s.") { s.advance(); break; }
                        }
                        if (kind == 7 && (s.bits(previous2) & 1)) {
                            const auto lo = lowerAscii(s.view(token));
                            if (lo == u"dr." || lo == u"st.") token.type = 5;
                        }
                        state = 30; s.advance(); break;
                    }
                    if (kind == 10) { s.bracket(token); s.colon = 0; s.advance(); break; }
                    if (kind == 11) {
                        if ((s.prevKind == 12 || s.prevKind == 19) && !s.brackets->failed &&
                            !s.brackets->stack.empty() && s.spacePosition <= s.brackets->stack.back().start) {
                            s.closing = 1; s.bracket(token); s.colon = 0; s.advance(); return -5;
                        }
                        s.bracket(token); s.colon = 0; s.advance(); break;
                    }
                    if (kind == 12 || kind == 19) { s.flag310 = 1; s.advance(); return -3; }
                    if (kind == 13) { state = 5; s.advance(); break; }
                    if (kind == 14) {
                        const bool numPrev = s.numeric(previous) || s.numeric(previous2);
                        if (!s.colon) { if (s.first(token) == 0x3a && !numPrev) { s.colon = 1; state = 20; } }
                        else if (s.first(token) != 0x3a || !numPrev) state = 20;
                        s.advance(); break;
                    }
                    if (kind == 16 || kind == 17) return -7;
                    if (kind == 8 || kind == 9 || kind == 18) { state = 80; s.advance(); break; }
                    s.advance(); break;
                case 5: {
                    const bool isNum = s.numeric(token);
                    bool open = false;
                    if (previous2.type < 2 || previous2.type == 10) { open = true; quoteAnchor = token.start; }
                    else { open = (previous.start == quoteAnchor); if (open) quoteAnchor = token.start; }
                    s.quoteAdjust(previous, open, false, isNum);
                    s.normalizeQuotes();
                    state = 0; break;
                }
                case 10:
                    state = 0;
                    if (kind == 12 && s.first(token) == 0x2e) {
                        const bool exempt = (previous2.type == 27 && s.first(previous2) == 0xb0) ||
                                            (previous2.type == 15 && (s.first(previous2) == 0xba || s.first(previous2) == 0x2da));
                        if (exempt) { s.advance(); return -3; }
                        state = 30; s.advance();
                    }
                    break;
                case 15:
                    state = 0;
                    if (kind == 12 && s.first(token) == 0x2e) {
                        const auto word = s.view(previous);
                        bool valid = true;
                        for (size_t i = 0; i < word.size(); ++i) {
                            if (i % 2 ? word[i] != 0x2e : !(sentenceCharacterBits(word[i]) & 1)) { valid = false; break; }
                        }
                        if (valid) s.advance();
                    }
                    break;
                case 20:
                    state = 0;
                    if (isSpaceType(kind)) { state = 25; s.advance(); }
                    break;
                case 25:
                    if (isSpaceType(kind)) { s.advance(); break; }
                    return -1;
                case 30:
                    if (s.prevKind == 7) {
                        if (kind == 1 && token.length > 1) { s.flag310 = 1; return -7; }
                        state = 0; break;
                    }
                    s.dotted = 1;
                    if (isSpaceType(kind)) {
                        if (token.length < 2) { state = 40; s.advance(); break; }
                        s.flag310 = 1; return -4;
                    }
                    if ((kind == 11 && previous2.type != 10) || kind == 12 || kind == 18 ||
                        (kind == 13 && detail::isSentenceDoubleQuote(s.first(token)))) {
                        s.flag310 = 1; return -4;
                    }
                    if (kind == 16 || kind == 17) {
                        if (previous2.type != 0 || lowerAscii(s.view(previous)) == u"no.") s.flag310 = 1;
                        return -7;
                    }
                    state = 0; break;
                case 40:
                    if (kind == 11 || kind == 12) { s.flag310 = 1; return -4; }
                    if (kind == 16 || kind == 17) return -7;
                    if (previous2.type == 6 && !s.numeric(token) && !(s.bits(token) & 2)) { s.flag310 = 1; return -7; }
                    state = 0; break;
                case 60:
                    if (kind == 10) { s.flag310 = 1; return -4; }
                    if (kind > 10) {
                        if (kind == 11 || kind == 12) { s.flag310 = 1; return -4; }
                        if (kind == 13) return -7;
                        if (kind == 26) { s.advance(); break; }
                        state = 0; break;
                    }
                    if (!isWordType(kind)) { state = 0; break; }
                    if (!(s.bits(token) & 2) || s.numeric(token) || previous.length > 1 || previous2.type == 12) {
                        s.flag310 = 1;
                        if (s.prevKind == 26) {
                            const SentenceToken prevCopy = previous;
                            const SentenceToken prev2Copy = previous2;
                            s.finalize();
                            s.current = prevCopy;
                            s.kind = s.prevKind;
                            s.previous = prev2Copy;
                            s.prevKind = prev2Copy.type;
                            if (s.queue.size() < 4) {
                                s.previous2 = SentenceToken{};
                                s.prevKind = 0;
                            } else {
                                s.previous2 = s.queue[s.queue.size() - 3];
                                s.prevKind = s.previous2.type;
                                s.queue.pop_back();
                            }
                        }
                        return -7;
                    }
                    state = 0; break;
                case 80:
                    s.flag310 = 1;
                    if (isSpaceType(kind)) {
                        state = 60;
                        if (previous2.type == 8 || previous2.type == 12) previous.type = 12;
                        s.advance(); break;
                    }
                    if (kind == 8 || kind == 9 || kind == 13 || (kind == 12 && previous.type == 8 && s.first(token) == 0x2e)) {
                        s.advance(); break;
                    }
                    state = 0; break;
                case 90:
                    state = 0; break;
                default:
                    throw std::runtime_error("原普通句界状态无效");
            }
        }
        throw std::runtime_error("原普通句界扫描未收敛");
    }

    static int scanTerminal(State& s) {
        s.flag310 = 1;
        int state = 0;
        for (int steps = 0; steps < 4096; ++steps) {
            if (s.stopped()) return -7;
            if (s.kind == 19) return -6;
            const int kind = s.kind;
            if (state == 0) {
                if (isSpaceType(kind)) {
                    int next = -7;
                    if (s.current.length < 2) {
                        if (s.first(s.previous) == 0x2e || s.prevKind == 4) return -4;
                        next = 10;
                        if (kind == 1 && s.prevKind == 19) return -7;
                    }
                    s.advance();
                    if (next < 0) return next;
                    state = next;
                } else if (kind == 11) {
                    s.closing = 1;
                    if (s.brackets->failed || s.brackets->stack.empty()) return -4;
                    s.bracket(s.current);
                    s.closing = 0;
                    s.advance();
                    if (s.previous2.type == 19 && s.previous.type == 11 && s.previous.length == 1 &&
                        (s.first(s.previous) == 0x201d || s.first(s.previous) == 0x201e)) return -7;
                    return -4;
                } else if (kind == 12 || kind == 18) {
                    return -4;
                } else if (kind == 13 && detail::isSentenceSingleQuote(s.first(s.current))) {
                    s.quoteAdjust(s.current, false);
                    s.normalizeQuotes();
                    s.advance();
                    return -4;
                } else if (kind == 13) {
                    return -4;
                } else {
                    return s.prevKind == 19 ? -7 : -2;
                }
            } else {
                if (kind == 12) { s.advance(); state = 0; continue; }
                if ((*s.quote)[0] >= 1 || (*s.quote)[4] >= 1) return -4;
                return (!s.closing && !s.brackets->failed && !s.brackets->stack.empty()) ? -5 : -7;
            }
        }
        throw std::runtime_error("原标点后扫描未收敛");
    }

    static int scanClosing(State& s) {
        int state = 0;
        const int initialPrevious = s.prevKind;
        for (int steps = 0; steps < 4096; ++steps) {
            if (s.stopped()) return -7;
            if (s.kind == 19) return -6;
            const int kind = s.kind;
            if (state == 0) state = ((*s.quote)[0] > 0 || (*s.quote)[4] > 0) ? 20 : 10;
            switch (kind) {
                case 1:
                    if (!s.closing && s.current.length == 1 && s.prevKind == 13) { s.advance(); return -5; }
                    if (state == 10) {
                        const int next = (s.current.length == 1 &&
                            (s.prevKind == 11 || s.prevKind == 13 || (!s.brackets->failed && !s.brackets->stack.empty())))
                            ? -5 : -7;
                        s.advance();
                        return next;
                    }
                    s.advance(); break;
                case 2:
                    s.advance(); break;
                case 3:
                    if (initialPrevious == 5 && s.prevKind == 1 && s.previous.length == 1 && (s.bits(s.current) & 2)) return -2;
                    return (s.prevKind == 13 || (state == 10 && !s.closing &&
                            (s.prevKind == 11 || (!s.brackets->failed && !s.brackets->stack.empty())))) ? -5 : -7;
                case 11: {
                    const bool clear = !s.brackets->failed && !s.brackets->stack.empty();
                    s.bracket(s.current);
                    if (!clear) s.closing = 1;
                    s.advance(); break;
                }
                case 12: case 18:
                    s.advance(); break;
                case 13: {
                    const bool dbl = detail::isSentenceDoubleQuote(s.first(s.current));
                    s.quoteAdjust(s.current, false);
                    s.normalizeQuotes();
                    if (dbl) state = (state == 10 ? 20 : 0);
                    s.advance(); break;
                }
                case 14: return -2;
                default: return -7;
            }
        }
        throw std::runtime_error("原右引号后扫描未收敛");
    }

    static int scanAfterTerminal(State& s) {
        for (int steps = 0; steps < 4096; ++steps) {
            if (s.stopped()) return -7;
            if (isSpaceType(s.kind) || s.kind == 19) { s.advance(); continue; }
            if (s.kind == 11) { s.advance(); return -5; }
            if (s.kind == 12) { s.advance(); return -3; }
            s.flag310 = 1;
            return -7;
        }
        throw std::runtime_error("原中式终止后扫描未收敛");
    }

    static int scanNext(State& s) {
        for (int steps = 0; steps < 4096; ++steps) {
            if (s.stopped()) return -7;
            if (s.kind == 19) return -6;
            const int kind = s.kind;
            if (isSpaceType(kind)) { s.advance(); continue; }
            if (kind == 10) return -7;
            if (kind == 11) return -4;
            if (kind == 13) return s.prevKind != 1 ? -2 : -7;
            if (isWordType(kind)) {
                if (kind == 4 && (s.current.length == 2 || s.flag310)) return -7;
                const bool low = !(s.bits(s.current) & 1) && !(s.current.attribute & 0x40);
                if (!low) return -7;
                const int prev = s.previous2.type;
                const bool closingChineseQuote = prev == 19 && s.previous.type == 11 && s.previous.length == 1 &&
                    (s.first(s.previous) == 0x201d || s.first(s.previous) == 0x201e);
                if ((s.prevKind == 1 && (prev == 12 || prev == 11 || prev == 13)) || closingChineseQuote) {
                    s.flag310 = 1;
                    return -7;
                }
                return -2;
            }
            if (kind == 15 || kind == 27 || kind == 28 || kind == 29 || kind == 32) {
                if (s.dotted) { s.dotted = 0; return -2; }
                return -7;
            }
            return -2;
        }
        throw std::runtime_error("原后词扫描未收敛");
    }

public:
    explicit SentenceScanner(const SentenceLanguage& lang) : lang_(&lang) {}

    void reset() {
        brackets_.failed = false;
        brackets_.stack.clear();
        quote_.fill(0);
        lastFlag310_ = 0;
        lastFlag314_ = 0;
    }

    SentenceScanResult scan(std::u16string_view text) {
        require(text.size() <= 65536, "原句界扫描输入超长");
        size_t leading = 0;
        const size_t leadLimit = std::min(text.size(), size_t(500));
        while (leading < leadLimit && isSentenceSpace(text[leading])) ++leading;
        if (leading >= 500) {
            return {1, 500, 0, lastOffset_, lastFlag310_, lastFlag314_};
        }
        State s{};
        s.text = text.substr(leading);
        s.lang = lang_;
        s.brackets = &brackets_;
        s.quote = &quote_;
        s.advance();
        int state = -1;
        for (int steps = 0; state != -7; ++steps) {
            require(steps <= 4096, "原句界主循环未收敛");
            switch (state) {
                case -1: state = scanStart(s); break;
                case -2: state = scanBody(s); break;
                case -3: state = scanTerminal(s); break;
                case -4: state = scanClosing(s); break;
                case -5: state = scanNext(s); break;
                case -6: state = scanAfterTerminal(s); break;
                default: throw std::runtime_error("原句界主状态无效");
            }
        }
        auto [scannerOffset, flag310, flag314] = s.finalize();
        lastOffset_ = scannerOffset;
        lastFlag310_ = flag310;
        lastFlag314_ = flag314;
        size_t length = leading + scannerOffset;
        int flag = (flag310 != 0 || flag314 != 0) ? 1 : 0;
        if (length == 0 && !text.empty()) length = 1;
        if (length > 500) {
            length = leading;
            if (leading == 0) {
                int64_t at = 499;
                while (at >= 0 && !isSentenceCrtSpace(text[size_t(at)]) && !detail::isSentenceNewline(text[size_t(at)])) --at;
                while (at >= 0 && (isSentenceCrtSpace(text[size_t(at)]) || detail::isSentenceNewline(text[size_t(at)]))) --at;
                length = at < 0 ? 500 : size_t(at + 1);
            }
            flag = 0;
        }
        return {1, length, flag, scannerOffset, flag310, flag314};
    }
};

// 原 0d7d40 句子生产器（DOM 节点 0/6/7 + plain 入口）
struct SentenceDomNode {
    int kind = 0; // 0=文本, 6/7=控制边界
    int attribute = 0;
    std::u16string text;
};

struct ProducedSentence {
    int status = 1; // 0=有效段, 1=结束
    std::u16string text;
    size_t start = 0;
    size_t end = 0;
    int index = -1;
    size_t offset = 0;
    int breakFlag = 1;
};

class SentenceProducer {
    std::vector<SentenceDomNode> nodes_;
    std::vector<size_t> starts_;
    size_t total_ = 0;
    SentenceScanner scanner_;
    int index_ = -1;
    size_t offset_ = 0;
    int breakFlag_ = 1;

    size_t sourcePosition() const { return index_ < 0 ? total_ : starts_[size_t(index_)] + offset_; }
    void advanceNode() {
        index_ = (index_ + 1 < int(nodes_.size())) ? (index_ + 1) : -1;
        offset_ = 0;
    }

public:
    SentenceProducer(std::vector<SentenceDomNode> nodes, const SentenceLanguage& lang)
        : nodes_(std::move(nodes)), scanner_(lang) {
        require(nodes_.size() <= 1024, "原请求生产器节点过多");
        starts_.reserve(nodes_.size());
        for (const auto& n : nodes_) {
            require((n.kind == 0 || n.kind == 6 || n.kind == 7) && n.attribute == 0, "原请求生产器节点类型未覆盖");
            if (n.kind == 0) {
                require(n.text.size() <= 65536 && n.text.find(char16_t(0)) == std::u16string::npos, "原请求文本节点无效");
            } else {
                require(n.text.empty(), "原请求控制节点必须为空");
            }
            starts_.push_back(total_);
            total_ += n.text.size();
        }
        require(total_ <= 65536, "原请求总长度超限");
        index_ = nodes_.empty() ? -1 : 0;
    }

    static SentenceProducer createPlain(std::u16string text, const SentenceLanguage& lang) {
        require(text.size() <= 65536 && text.find(char16_t(0)) == std::u16string::npos, "原 plain 文本输入无效");
        for (char16_t& c : text) if (c == u'\r') c = u' ';
        std::vector<SentenceDomNode> nodes;
        nodes.push_back({7, 0, {}});
        nodes.push_back({6, 0, {}});
        nodes.push_back({0, 0, std::move(text)});
        return SentenceProducer(std::move(nodes), lang);
    }

    ProducedSentence next() {
        if (index_ < 0) return {1, {}, total_, total_, index_, offset_, breakFlag_};
        if (nodes_[size_t(index_)].kind == 0) {
            const auto& t = nodes_[size_t(index_)].text;
            while (offset_ < t.size() && detail::isSentenceNewline(t[offset_]) && isSentenceSpace(t[offset_])) ++offset_;
        }
        const size_t start = sourcePosition();
        size_t consumed = 0;
        bool cut = false;
        for (int steps = 0; steps < 4096; ++steps) {
            if (index_ < 0 || cut) {
                const bool curNil = index_ < 0;
                breakFlag_ = (curNil || nodes_[size_t(index_)].kind == 7 ||
                              (nodes_[size_t(index_)].kind == 0 && offset_ < nodes_[size_t(index_)].text.size() &&
                               detail::isSentenceNewline(nodes_[size_t(index_)].text[offset_]))) ? 1 : 0;
                const size_t end = sourcePosition();
                std::u16string out;
                for (size_t at = 0; at < nodes_.size(); ++at) {
                    if (nodes_[at].kind != 0) continue;
                    const size_t nodeLen = nodes_[at].text.size();
                    const size_t from = start > starts_[at] ? start - starts_[at] : 0;
                    const size_t to = end > starts_[at] ? std::min(nodeLen, end - starts_[at]) : 0;
                    if (to > from) out.append(nodes_[at].text, from, to - from);
                }
                return {0, std::move(out), start, end, index_, offset_, breakFlag_};
            }
            const auto& node = nodes_[size_t(index_)];
            if (node.kind == 0 && offset_ < node.text.size()) {
                const size_t before = offset_;
                const size_t remaining = node.text.size() - offset_;
                const auto scan = scanner_.scan(std::u16string_view(node.text).substr(offset_));
                require(scan.status == 1 && scan.length >= 1 && scan.length <= remaining, "原句界扫描返回无效");
                offset_ += scan.length;
                size_t added = scan.length;
                if (scan.flag) {
                    while (offset_ < node.text.size() && consumed + added < 500 &&
                           !detail::isSentenceNewline(node.text[offset_]) && isSentenceSpace(node.text[offset_])) {
                        ++offset_;
                        ++added;
                    }
                }
                consumed += added;
                cut = (scan.flag != 0) || remaining >= 500;
                if (consumed > 500) { cut = true; consumed -= added; offset_ = before; }
            }
            const bool ended = node.kind != 0 || offset_ >= node.text.size();
            if (!cut && ended && consumed > 0 && index_ + 1 < int(nodes_.size()) &&
                (nodes_[size_t(index_ + 1)].kind == 6 || nodes_[size_t(index_ + 1)].kind == 7)) {
                cut = true;
            }
            if (cut) {
                if (ended) {
                    if (index_ + 1 >= int(nodes_.size())) advanceNode();
                    else if (nodes_[size_t(index_ + 1)].kind == 6 || nodes_[size_t(index_ + 1)].kind == 7) advanceNode();
                }
                continue;
            }
            if (ended) { advanceNode(); continue; }
        }
        throw std::runtime_error("原请求生产器未收敛");
    }

    std::vector<ProducedSentence> produceAll() {
        std::vector<ProducedSentence> out;
        for (int i = 0; i < 4096; ++i) {
            auto seg = next();
            if (seg.status != 0) break;
            out.push_back(std::move(seg));
        }
        return out;
    }
};

} // namespace cpp_frontend
