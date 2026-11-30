/* 原模型截图专用：不分析拓扑、不减面，不复制编辑器的边界和拾取缓存。 */
function createContourFourView(E){
  'use strict';
  const views=[{id:'front',label:'正面',yaw:0,pitch:0},{id:'right',label:'右侧',yaw:Math.PI/2,pitch:0},{id:'back',label:'背面',yaw:Math.PI,pitch:0},{id:'oblique45',label:'前右斜上方 45°',yaw:Math.PI/4,pitch:Math.PI/4}];
  function corners(bounds){const out=[];for(const x of [bounds.lo[0],bounds.hi[0]])for(const y of [bounds.lo[1],bounds.hi[1]])for(const z of [bounds.lo[2],bounds.hi[2]])out.push([x,y,z]);return out;}
  function basis(view){
    const forward=[Math.sin(view.yaw)*Math.cos(view.pitch),Math.sin(view.pitch),Math.cos(view.yaw)*Math.cos(view.pitch)],right=E.unit(E.cross([0,1,0],forward)),up=E.cross(forward,right);
    return {forward,right,up};
  }
  function camera(view,bounds){
    // 用四个视角共同的投影范围决定比例，侧视不会被单独放大。
    let maximum=0;for(const item of views){const axes=basis(item);for(const p of corners(bounds))maximum=Math.max(maximum,Math.abs(E.dot(p,axes.right)),Math.abs(E.dot(p,axes.up)));}
    const halfExtent=Math.max(maximum*1.12,1e-6),{forward,right,up}=basis(view);
    const matrix=[right[0]/halfExtent,up[0]/halfExtent,-forward[0]/2,0,right[1]/halfExtent,up[1]/halfExtent,-forward[1]/2,0,right[2]/halfExtent,up[2]/halfExtent,-forward[2]/2,0,0,0,0,1];
    return {forward,right,up,halfExtent,matrix};
  }
  function pack(mesh,progress=()=>{}){
    const bounds=E.bounds(mesh),scale=bounds.diagonal;if(!(scale>0))throw Error('模型尺寸无效。');
    const uv=mesh.sourceUV||mesh.uv,normal=mesh.sourceNormals,hasUV=!!(uv?.uv?.length&&uv.indices?.length===mesh.faces.length),hasNormals=!!(normal?.vectors?.length&&normal.indices?.length===mesh.faces.length);
    const triangles=mesh.faces.reduce((sum,f)=>sum+f.length-2,0),data=new Float32Array(triangles*3*8);let offset=0;
    for(let fi=0;fi<mesh.faces.length;fi++){
      const face=mesh.faces[fi],local=face.length===3?[[0,1,2]]:E.triangulate({vertices:face.map(id=>mesh.vertices[id]),faces:[face.map((_,i)=>i)]}).faces;
      for(const triangle of local){
        const fallback=hasNormals?null:E.faceData(mesh,triangle.map(index=>face[index])).normal;
        for(const index of triangle){
          const point=mesh.vertices[face[index]],n=hasNormals?normal.vectors[normal.indices[fi][index]]:fallback,tex=hasUV?uv.uv[uv.indices[fi][index]]:[0,0];
          if(!n||!tex||!n.every(Number.isFinite)||!tex.every(Number.isFinite))throw Error('模型的UV或法线索引无效。');
          for(let k=0;k<3;k++)data[offset++]=(point[k]-bounds.center[k])/scale;
          for(let k=0;k<3;k++)data[offset++]=n[k];data[offset++]=tex[0];data[offset++]=tex[1];
        }
      }
      if(fi%250000===0)progress(`准备原模型渲染 ${fi.toLocaleString()} / ${mesh.faces.length.toLocaleString()}`);
    }
    return {data,triangles,vertices:mesh.vertices.length,faces:mesh.faces.length,hasUV,hasNormals,bounds:{lo:bounds.lo.map((v,k)=>(v-bounds.center[k])/scale),hi:bounds.hi.map((v,k)=>(v-bounds.center[k])/scale)},sourceBounds:bounds};
  }
  // 使用原多边形的边，不把渲染三角化产生的对角线冒充布线。
  function packEdges(mesh){
    const b=E.bounds(mesh),seen=new Set(),lines=[];
    for(const f of mesh.faces)for(let i=0;i<f.length;i++){
      const a=f[i],c=f[(i+1)%f.length],key=E.key(a,c);if(seen.has(key))continue;seen.add(key);
      for(const id of [a,c])for(let k=0;k<3;k++)lines.push((mesh.vertices[id][k]-b.center[k])/b.diagonal);
    }
    return new Float32Array(lines);
  }
  function renderer(canvas,packed,image,edges=null){
    const gl=canvas.getContext('webgl',{antialias:true,preserveDrawingBuffer:true,alpha:false});if(!gl)throw Error('无法启用WebGL，请打开浏览器硬件加速。');
    if(image&&!packed.hasUV)throw Error('此模型没有完整原UV，无法对应贴图。请移除贴图后查看灰模。');
    if(image&&(image.width>gl.getParameter(gl.MAX_TEXTURE_SIZE)||image.height>gl.getParameter(gl.MAX_TEXTURE_SIZE)))throw Error('贴图尺寸超过本机显卡支持范围。');
    const shaders=[];
    const compile=(type,text)=>{const shader=gl.createShader(type);gl.shaderSource(shader,text);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));shaders.push(shader);return shader;};
    const program=gl.createProgram();
    gl.attachShader(program,compile(gl.VERTEX_SHADER,'attribute vec3 position;attribute vec3 normal;attribute vec2 uv;uniform mat4 matrix;varying vec3 n;varying vec2 tex;void main(){gl_Position=matrix*vec4(position,1.0);n=normal;tex=uv;}'));
    gl.attachShader(program,compile(gl.FRAGMENT_SHADER,'precision mediump float;varying vec3 n;varying vec2 tex;uniform sampler2D colorMap;uniform bool textured;void main(){if(textured){gl_FragColor=vec4(texture2D(colorMap,vec2(tex.x,1.0-tex.y)).rgb,1.0);}else{float light=.45+.55*abs(dot(normalize(n),normalize(vec3(.3,.7,1.0))));gl_FragColor=vec4(vec3(.65,.7,.66)*light,1.0);}}'));
    gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));gl.useProgram(program);
    const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,packed.data,gl.STATIC_DRAW);
    for(const [name,count,offset] of [['position',3,0],['normal',3,12],['uv',2,24]]){const location=gl.getAttribLocation(program,name);gl.enableVertexAttribArray(location);gl.vertexAttribPointer(location,count,gl.FLOAT,false,32,offset);}
    const texture=gl.createTexture();gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);
    const pixels=image||{width:1,height:1,data:new Uint8Array([255,255,255,255])};
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,pixels.width,pixels.height,0,gl.RGBA,gl.UNSIGNED_BYTE,pixels.data);
    const power2=n=>(n&(n-1))===0,wrap=power2(pixels.width)&&power2(pixels.height)?gl.REPEAT:gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,wrap);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,wrap);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.uniform1i(gl.getUniformLocation(program,'colorMap'),0);gl.uniform1i(gl.getUniformLocation(program,'textured'),!!image);
    gl.enable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.clearColor(.925,.943,.906,1);
    const matrix=gl.getUniformLocation(program,'matrix');let lost=false;
    let lineProgram=null,lineBuffer=null;
    if(edges?.length){
      lineProgram=gl.createProgram();
      gl.attachShader(lineProgram,compile(gl.VERTEX_SHADER,'attribute vec3 position;uniform mat4 matrix;void main(){gl_Position=matrix*vec4(position,1.0);}'));
      gl.attachShader(lineProgram,compile(gl.FRAGMENT_SHADER,'precision mediump float;void main(){gl_FragColor=vec4(.12,.17,.14,1.0);}'));
      gl.linkProgram(lineProgram);if(!gl.getProgramParameter(lineProgram,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(lineProgram));
      lineBuffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,lineBuffer);gl.bufferData(gl.ARRAY_BUFFER,edges,gl.STATIC_DRAW);
    }
    const onLost=event=>{event.preventDefault();lost=true;};canvas.addEventListener('webglcontextlost',onLost);
    return {draw(view){
      if(lost||gl.isContextLost())throw Error('显卡上下文丢失，请重新导入模型。');
      gl.viewport(0,0,canvas.width,canvas.height);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      const transform=new Float32Array(camera(view,packed.bounds).matrix);
      gl.useProgram(program);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      for(const [name,count,offset] of [['position',3,0],['normal',3,12],['uv',2,24]]){const at=gl.getAttribLocation(program,name);gl.enableVertexAttribArray(at);gl.vertexAttribPointer(at,count,gl.FLOAT,false,32,offset);}
      gl.uniformMatrix4fv(matrix,false,transform);
      if(lineProgram){gl.enable(gl.POLYGON_OFFSET_FILL);gl.polygonOffset(1,1);}
      gl.drawArrays(gl.TRIANGLES,0,packed.triangles*3);gl.disable(gl.POLYGON_OFFSET_FILL);
      if(lineProgram){
        gl.useProgram(lineProgram);gl.bindBuffer(gl.ARRAY_BUFFER,lineBuffer);
        for(let i=0;i<gl.getParameter(gl.MAX_VERTEX_ATTRIBS);i++)gl.disableVertexAttribArray(i);
        const at=gl.getAttribLocation(lineProgram,'position');gl.enableVertexAttribArray(at);gl.vertexAttribPointer(at,3,gl.FLOAT,false,12,0);
        gl.uniformMatrix4fv(gl.getUniformLocation(lineProgram,'matrix'),false,transform);gl.drawArrays(gl.LINES,0,edges.length/3);
      }
      gl.finish();const error=gl.getError();if(error!==gl.NO_ERROR)throw Error('显卡渲染失败：'+error);
    },destroy(){canvas.removeEventListener('webglcontextlost',onLost);gl.deleteBuffer(buffer);gl.deleteTexture(texture);gl.deleteProgram(program);if(lineBuffer)gl.deleteBuffer(lineBuffer);if(lineProgram)gl.deleteProgram(lineProgram);for(const shader of shaders)gl.deleteShader(shader);}};
  }
  return {views,corners,camera,pack,packEdges,renderer};
}
if(typeof module!=='undefined')module.exports=createContourFourView;
