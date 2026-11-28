// 浏览器驱动可能在软件渲染退出时等待 GPU；只结束本用例创建的浏览器进程。
module.exports=async browser=>{
  if(!browser)return;
  const timeout=setTimeout(()=>browser.process()?.kill('SIGKILL'),5000);
  try{await browser.close()}finally{clearTimeout(timeout)}
};
