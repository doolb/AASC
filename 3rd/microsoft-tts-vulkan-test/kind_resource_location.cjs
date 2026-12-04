/** 查找本机容器中英文类别资源的位置，不复制或导出资源内容。 */
const fs=require('fs');
const ROOT='14989f09ab92984ea8b382867d871cc5',DIRECTORY='bc04f7e548f6d14186f2b0fe5c0fbfff';
const TYPE='9e35a2005fc08241aacc31bef50d04ef',INSTANCE='73504d4d80af404b941702da510d2bdc';
module.exports=function findKindResource(file){
  const fd=fs.openSync(file,'r');
  try{
    const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size<40||stat.size>128*1024*1024)throw new Error('语言容器无效');
    const header=(offset,end)=>{
      if(offset+40>end)throw new Error('语言容器无效');const b=Buffer.alloc(40);
      if(fs.readSync(fd,b,0,40,offset)!==40)throw new Error('语言容器无效');
      const size=b.readBigUInt64LE(32);if(size>BigInt(end-offset-40))throw new Error('语言容器无效');
      return {type:b.toString('hex',0,16),instance:b.toString('hex',16,32),start:offset+40,end:offset+40+Number(size)};
    };
    const root=header(0,stat.size);if(root.type!==ROOT||root.end!==stat.size)throw new Error('语言容器无效');
    let result=null,nodes=0;
    const visit=(start,end,depth)=>{
      let offset=start;while(offset<end){
        if(++nodes>1024)throw new Error('语言容器无效');const node=header(offset,end);
        if(node.type===TYPE&&node.instance===INSTANCE){
          if(result||node.end-node.start>4*1024*1024||node.end===node.start)throw new Error('语言资源无效');
          result={offset:node.start,size:node.end-node.start};
        }
        if(depth===0&&node.type===DIRECTORY)visit(node.start,node.end,1);
        offset=node.end===end?end:Math.ceil(node.end/8)*8;if(offset>end)throw new Error('语言容器无效');
      }
    };
    visit(root.start,root.end,0);if(!result)throw new Error('缺少英文类别资源');return result;
  }finally{fs.closeSync(fd);}
};
