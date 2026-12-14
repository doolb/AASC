
- ✅ [2026-12-05] 恢复受限英文到晓晓后端的原音素映射：`native_cross_phone_mapping.mjs` 从本机资源内存解析 46 项映射，隔离探针与 `compare_cross_pron_map.mjs` 对照五个同次词典候选及各 3336 项输入/容量边界；中文映射、参考音频哈希及 Python 25 / Node 269 项通过。完整英文规范化、韵律和生产验收未完成，Wine 默认保留。

- ✅ [2026-12-05] 增加受限英文单词声学输入研究：`native_english_word_encoder.mjs` 和 `compare_english_word_encoder.mjs` 将英文词典、重音及跨语言映射连接至编码器，13 个同次参考输入及速度一致。实际 CPU 合成发现 world、computer 各相差一个声学帧，hello 的编码器最大绝对差约 0.01670；Python 25 / Node 270 项通过。整句、音频数值与生产验收未完成，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限英文到中文词性编号映射：`native_cross_pos_mapping.mjs` 在内存解析原版本 0 网络的 22 项映射；`dll-cross-pos-reference.c` 和 `probe:dll-cross-pos` 对照原函数 256 个输入、状态及输出缓冲全部一致，Python 25 / Node 271 项通过。候选组和整句仍未完成，Wine 默认保留。

- ✅ [2026-12-05] 连接英文词典到中文词性候选：`native_cross_pos_candidates.mjs` 保留映射后变体顺序并对中文基础词性去重；`dll-cross-candidates-reference.c` 对照原 1ef984 的 530 词（324 个词典命中）一致，Python 25 / Node 272 项通过。上下文、映射失败部分结果和完整请求仍未完成，Wine 默认保留。

- ✅ [2026-12-05] 连接受限英文请求到声学输入研究链：`native_kind_request.mjs` 独立拆分单小写词并应用跨语言候选、中文词性和类别规则；`compare_kind_raw_pipeline.mjs --english` 对照 7 请求、147 分类属性、47 后端码及编码器张量，中文回归与 Python 25 / Node 273 项通过。完整英文及音频数值差异仍未解决，Wine 默认保留。

- ✅ [2026-12-05] 扩展受限英文单词研究至词典命中的大小写词：6 个单候选词的 126 分类属性、58 后端码与编码器输入同次一致；发现 iPhone 分隔符及 AI 缩写差异后，`native_english_word_encoder.mjs` 对多候选和特殊分隔符明确拒绝，Python 25 / Node 273 项通过。完整大小写、缩写和音频等价仍未完成，Wine 默认保留。

- ✅ [2026-12-05] 增加隔离大小写发音路径追踪：`case-pronunciation-trace-hook.c`、`case_pronunciation_reference.mjs` 和 `capture:case-pronunciation-trace` 校验调用与结束清单；OpenAI 追踪到 `120f65 → 1de760` 返回未处理，四个对照词在该层零调用，参考音频哈希与 Python 25 / Node 274 项通过。实际拆分和生产验收仍未完成，Wine 默认保留。

- ✅ [2026-12-05] 恢复受限原大小写及字母拼读链：`native_case_network.mjs` 对照原 539 项匹配/输出，`native_spellout.mjs` 在内存解析原拼读表，`native_case_pronouncer.mjs` 对照 6 个同次请求的 43 片段/184 音素（含 A–Z）；5 个未登录词贯通独立请求到编码器，中文 TN 前缀 556 例及 Python 25 / Node 277 项通过。OpenAI 与 GitHub 的 CPU 输出长度与原版一致，但相关系数分别约 0.99999971 / 0.98337；完整大小写、韵律与生产验收未完成，Wine 默认保留。

- ✅ [2026-12-05] 复刻原单层拼读器并增加隔离直接探针：`native_spellout.mjs` 保留未知项、空读音、原分隔符和容量错误语义，`spellout-probe-hook.c` / `compare_spellout_probe.mjs` 与原函数对照 65558 项一致；OpenAI/hello 词链回归及 Python 25 / Node 279 项通过。IT/TV 暴露短大写优先级差异，相关入口保守拒绝；完整韵律、音频等价和生产验收未完成，Wine 默认保留。
