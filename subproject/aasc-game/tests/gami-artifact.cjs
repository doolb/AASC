const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

// 允许将截图和失败现场保存到有空间的目录，避免测试依赖全局 /tmp 配额。
module.exports=name=>{
  const directory=process.env.GAMI_ARTIFACT_DIR||path.join(os.tmpdir(),'aasc-gami-tests');
  fs.mkdirSync(directory,{recursive:true});return path.join(directory,name);
};
