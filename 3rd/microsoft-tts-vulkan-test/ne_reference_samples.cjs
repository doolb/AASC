// 人工合成的实体参考输入；不包含从模型或捕获结果导出的数据。
module.exports = function makeNeReferenceSamples() {
  const prefixes = ['', '汉', 'abc', ' ', '汉字', 'A ', '12', '，', '.', 'ab-', '中A'];
  const suffixes = ['', '汉', 'abc', ' ', '汉字', ' B', '12', '，', '.', '-ab', 'A中'];
  const samples = [];
  for (const value of ['😀', '🙂', '123个', 'http://a.com', 'A@B.COM']) {
    for (const prefix of prefixes) for (let index = 0; index < suffixes.length; index += 2) samples.push(prefix + value + suffixes[index]);
  }
  // 单独的日期、分数、混合字母及多表情样本用于检验先前推导未覆盖的输入。
  for (const value of ['42.5%', '1/2', '2026-12-05', 'ABC-42', '2025年', '10:30', '张三', '中🙂文', '🙂😀', 'foo@example.com', '🚀', '-12元']) {
    for (const prefix of ['', '汉', 'abc', 'A ']) for (const suffix of ['', '汉', 'abc', '12']) samples.push(prefix + value + suffix);
  }
  return samples;
};
