'use strict';
// 与 RemoteGamepadPage.cs 使用同一占位规范。模板和允许内嵌的片段均来自当前工程，运行时不接受任何路径参数。
const fs = require('node:fs/promises');
const path = require('node:path');
const directory = path.join(__dirname, '../web');
async function compose() {
  const template = await fs.readFile(path.join(directory,'index.html'),'utf8');
  const files = new Map();
  const marker = /\/\* @inline ([a-z-]+\.(?:js|css|html)) \*\//g;
  for (const [,name] of template.matchAll(marker)) {
    if (files.has(name)) throw new Error('重复的网页片段 '+name);
    const value = await fs.readFile(path.join(directory,'modules',name),'utf8');
    if (name.endsWith('.js') && /<\/script/i.test(value)) throw new Error('脚本片段含 HTML 结束标签');
    files.set(name,value);
  }
  const html=template.replace(marker,(_,name)=>files.get(name));
  if (html.includes('/* @inline')) throw new Error('未实现的网页片段');
  return html;
}
module.exports = compose;
async function build() {
  const html=await compose();
  const output=path.join(__dirname,'../artifacts/web');
  await fs.mkdir(output,{recursive:true});
  await fs.writeFile(path.join(output,'index.html'),html);
  console.log('独立单页 artifacts/web/index.html',Buffer.byteLength(html),'字节');
}
if(require.main===module)build().catch(error=>{console.error(error.message);process.exitCode=1;});
