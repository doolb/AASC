/** 从本机资源在内存构造受控属性，不保存或提交资源内容。 */
export function buildNativeKindRuleSample(table,key,variant){
  if(!table||table.attributeCount!==20||!Number.isInteger(key)||key<0||key>=table.count||!Number.isInteger(variant))throw new Error('类别规则样本无效');
  const rules=table.rulesAt(key);if(variant<0||variant>=rules.length+2)throw new Error('类别规则样本无效');
  const properties=table.attributeTypes.map((type)=>type===1?(variant===1?'x':''):(variant===1?1:0));properties[19]='W';
  if(variant>=2)for(const condition of rules[variant-2].conditions){
    if(condition.attribute===19)continue;let value=condition.value;
    if(typeof value==='string'){if(condition.operator===15)value+='x';if(condition.operator===20)value=value.replaceAll('*','a');}
    properties[condition.attribute]=value;
  }
  return Object.freeze(properties);
}
