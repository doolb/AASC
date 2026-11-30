/* 按已审查路径构造独立封闭部件；仅配置保存具体模型轮廓，模块不读取模型名称。 */
function createContourReferenceAssembly(E){
  'use strict';
  function samples(path,steps=2){
    const out=[];
    for(let i=0;i<path.length-1;i++)for(let j=0;j<steps;j++){
      const t=j/steps,p0=path[Math.max(0,i-1)],p1=path[i],p2=path[i+1],p3=path[Math.min(path.length-1,i+2)];
      out.push([0,1,2].map(k=>.5*((2*p1[k])+(-p0[k]+p2[k])*t+(2*p0[k]-5*p1[k]+4*p2[k]-p3[k])*t*t+(-p0[k]+3*p1[k]-3*p2[k]+p3[k])*t*t*t)));
    }
    out.push(path.at(-1).slice());return out;
  }
  function sweep(part){
    const path=samples(part.path,part.steps||2),vertices=[],faces=[],back=part.back,front=part.front,bevel=(front-back)*.12;
    // 八点截面保留宽正背面和窄倒角，两侧厚度不跟随高模文字起伏。
    const section=[[-1,back+bevel],[-.78,back],[.78,back],[1,back+bevel],[1,front-bevel],[.78,front],[-.78,front],[-1,front-bevel]];
    for(let i=0;i<path.length;i++){
      const a=path[Math.max(0,i-1)],b=path[Math.min(path.length-1,i+1)],dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
      if(length<1e-8||path[i][2]<=0)throw Error('参考路径出现无效切线或宽度。');
      for(const [width,z] of section)vertices.push([path[i][0]-dy/length*path[i][2]*width,path[i][1]+dx/length*path[i][2]*width,z]);
    }
    for(let i=0;i<path.length-1;i++)for(let k=0;k<8;k++)faces.push([i*8+k,i*8+(k+1)%8,(i+1)*8+(k+1)%8,(i+1)*8+k]);
    // 端部扇面只用于封口，主体仍为沿路径连续的四边面带。
    for(const index of [0,path.length-1]){const center=vertices.length;vertices.push([path[index][0],path[index][1],(front+back)/2]);for(let k=0;k<8;k++)faces.push([center,index*8+k,index*8+(k+1)%8]);}
    return {vertices,faces};
  }
  function board(part){
    const vertices=[],faces=[],cols=4;
    for(const z of [part.front,part.back])for(const [y,width] of part.rows)for(let j=0;j<=cols;j++)vertices.push([(part.center??.5)+width*(2*j/cols-1),y,z]);
    const count=vertices.length/2,edges=new Map();
    for(let r=0;r<part.rows.length-1;r++)for(let j=0;j<cols;j++){
      const a=r*(cols+1)+j,f=[a,a+1,a+cols+2,a+cols+1];faces.push(f,f.map(i=>i+count).reverse());
      for(let k=0;k<4;k++){const a=f[k],b=f[(k+1)%4],key=E.key(a,b);if(edges.has(key))edges.delete(key);else edges.set(key,[a,b]);}
    }
    for(const [a,b] of edges.values())faces.push([a,b,b+count,a+count]);
    return {vertices,faces};
  }
  function improveCaps(mesh){
    const f=mesh.faces,v=mesh.vertices;
    const turn=(a,b,c)=>(v[b][0]-v[a][0])*(v[c][1]-v[a][1])-(v[b][1]-v[a][1])*(v[c][0]-v[a][0]);
    const quality=t=>Math.abs(turn(...t))/(E.dist(v[t[0]],v[t[1]])**2+E.dist(v[t[1]],v[t[2]])**2+E.dist(v[t[2]],v[t[0]])**2);
    // 仅翻转内部对角线；提升最差三角形质量，保留凹边界和所有顶点。
    for(let pass=0;pass<80;pass++){
      const edges=new Map();let changed=false;
      f.forEach((t,i)=>t.forEach((a,k)=>{const b=t[(k+1)%3],key=E.key(a,b);if(!edges.has(key))edges.set(key,[]);edges.get(key).push({i,a,b,c:t[(k+2)%3]});}));
      const used=new Set();
      for(const pair of edges.values()){
        if(pair.length!==2)continue;
        const [p,q]=pair;if(used.has(p.i)||used.has(q.i))continue;
        const {a,b,c}=p,d=q.c;
        if(turn(c,d,a)*turn(c,d,b)>=-1e-18||turn(a,b,c)*turn(a,b,d)>=-1e-18)continue;
        const t1=[c,d,a],t2=[d,c,b];
        if(Math.min(quality(t1),quality(t2))<=Math.min(quality(f[p.i]),quality(f[q.i]))+1e-8)continue;
        f[p.i]=t1;f[q.i]=t2;used.add(p.i);used.add(q.i);changed=true;
      }
      if(!changed)break;
    }
    return f;
  }
  function solidOutline(part){
    // 同一外轮廓贯穿前后，内装饰不参与挖孔；窄倒角仅影响前后端缘。
    const n=part.outline.length,vertices=[],faces=[],depth=part.front-part.back;
    if(n<3||depth<=0)throw Error('连续主体轮廓或厚度无效。');
    const rings=[[part.back,.99],[part.back+depth*.08,1],[part.front-depth*.08,1],[part.front,.99]];
    for(const [z,scale] of rings)for(const [x,y] of part.outline)vertices.push([.5+(x-.5)*scale,.5+(y-.5)*scale,z]);
    for(let r=0;r<3;r++)for(let i=0;i<n;i++){const j=(i+1)%n;faces.push([r*n+i,r*n+j,(r+1)*n+j,(r+1)*n+i]);}
    // 凹面采用现有耳切三角化，禁止中心扇面跨越凹口。
    const caps=E.triangulate({vertices,faces:[Array.from({length:n},(_,i)=>i),Array.from({length:n},(_,i)=>3*n+i)]});
    faces.push(...improveCaps(caps));return {vertices,faces};
  }
  function build(config,bounds){
    if(!config?.parts?.length)throw Error('缺少参考拆件配置。');
    const mesh={vertices:[],faces:[]},parts=[],builders={sweep,board,solidOutline};
    for(const part of config.parts){
      const builder=builders[part.type];if(!builder)throw Error('未知参考构面类型。');
      const local=builder(part),vertexStart=mesh.vertices.length,faceStart=mesh.faces.length;
      for(const v of local.vertices)mesh.vertices.push(v.map((x,k)=>bounds.lo[k]+x*(bounds.hi[k]-bounds.lo[k])));
      mesh.faces.push(...local.faces.map(f=>f.map(i=>i+vertexStart)));
      parts.push({name:part.name,role:part.type,colorMode:part.colorMode||'jade',vertexStart,vertexEnd:mesh.vertices.length,faceStart,faceEnd:mesh.faces.length});
    }
    const result=E.orient(mesh),health=E.audit(result);
    if(!health.valid||health.boundaryEdges)throw Error('参考拆件构面未通过封闭拓扑检查。');
    result.assemblyReport={parts,palette:config.palette,textGeometry:false,budgetPolicy:'structure',reference:config.reference,quads:health.quads,triangles:health.triangles};
    result.method='参考图路径拆件构面';return result;
  }
  return {build};
}
if(typeof module!=='undefined')module.exports=createContourReferenceAssembly;
