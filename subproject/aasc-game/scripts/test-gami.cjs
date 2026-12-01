const {spawn}=require('node:child_process');
const path=require('node:path');

// npm 追加的筛选参数必须位于测试文件前，避免 Node 将它们当作文件参数而意外运行全部浏览器。
const files=['tests/gami-examples.test.js','tests/gami-examples-browser.test.js','tests/gami-reverse-browser.test.js','tests/gami-reverse.test.js','tests/gami-collapse-browser.test.js','tests/gami-crane-workflow-browser.test.js','tests/gami-workflow.test.js','tests/gami.test.js','tests/gami-hand.test.js','tests/gami-hand-browser.test.js','tests/gami-touch-browser.test.js','tests/gami-grip.test.js','tests/gami-grip-browser.test.js','tests/gami-selection.test.js','tests/gami-selection-browser.test.js','tests/gami-mobile-browser.test.js','tests/gami-touch-buttons-browser.test.js'];
const child=spawn(process.execPath,['--test','--test-concurrency=1',...process.argv.slice(2),...files],{cwd:path.resolve(__dirname,'..'),stdio:'inherit',env:process.env});
child.on('error',error=>{console.error('折纸自测启动失败:',error.message);process.exitCode=1});
child.on('exit',(code,signal)=>{process.exitCode=code??(signal?1:0)});
