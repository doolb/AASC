// 人工构造实体文本与作用域，参考采集不携带模型或真实用户数据。
module.exports = function makeNormalizerSamples() {
  const groups = [
    [['123', 'sp:cardinal'], ['12', 'sp:cardinal'], ['0', 'sp:cardinal'], ['123个', 'sp:measurement'],
      ['45元', 'sp:currency'], ['2026年12月5日', 'sp:date'], ['42.5%', 'sp:percentage'], ['1/2', 'sp:fraction'],
      ['12:34', 'sp:time'], ['A@B.COM', 'sp:email'], ['http://a.com', 'sp:webUrl'], ['😀', 'sp:unicode_icon'],
      ['ABC', 'sp:default'], ['123', 'sp:date'], ['你好', 'sp:default'], ['１２３', 'sp:cardinal'],
      ['3.14', 'sp:cardinal'], ['12abc3', 'sp:cardinal']],
    [['$23.40', 'sp:currency'], ['-12元', 'sp:currency'], ['3.5米', 'sp:measurement'], ['10:30', 'sp:time'],
      ['2026-12-05', 'sp:date'], ['foo@example.com', 'sp:email'], ['Dr. Smith', 'sp:default'],
      ['Windows 11', 'sp:default'], ['Ⅳ', 'sp:default'], ['💡', 'sp:unicode_icon'],
      ['abc123', 'sp:default'], ['1/0', 'sp:fraction']]
  ];
  const samples = [];
  for (const values of groups) for (const [value, scope] of values) {
    for (const prefix of ['', ' ', '汉']) for (const suffix of ['', ' ', '汉', '7']) samples.push({ text: prefix + value + suffix, scope });
  }
  return samples;
};
