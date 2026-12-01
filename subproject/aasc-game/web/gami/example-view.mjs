import * as THREE from './three.mjs';
import {faceNormal,layerDisplacements,paperThickness} from './paper-topology.mjs';

// 独立演示场景只更新纸面缓冲；相机输入不修改工作台，也不触发折叠求解。
export function createExampleView(canvas){
  const renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false});
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.65));
  const scene=new THREE.Scene();scene.background=new THREE.Color('#c9d7ca');
  scene.add(new THREE.HemisphereLight(0xffffff,0x677664,2.3));
  const light=new THREE.DirectionalLight(0xfff2dc,2.4);light.position.set(-3,5,4);scene.add(light);
  const camera=new THREE.PerspectiveCamera(38,1,.01,100),paper=new THREE.Group();scene.add(paper);
  const materials=[new THREE.MeshStandardMaterial({color:'#668f99',roughness:.92,side:THREE.FrontSide}),new THREE.MeshStandardMaterial({color:'#f5ead3',roughness:.92,side:THREE.BackSide})];
  const meshes=materials.map(material=>{const mesh=new THREE.Mesh(new THREE.BufferGeometry(),material);paper.add(mesh);return mesh});
  const lineMaterial=new THREE.LineBasicMaterial({color:'#4b645e',transparent:true,opacity:.42});
  const lines=new THREE.LineSegments(new THREE.BufferGeometry(),lineMaterial);paper.add(lines);
  let yaw=.12,pitch=1.03,distance=4.8,disposed=false,draws=0;
  function render(){if(disposed)return;camera.position.set(distance*Math.cos(pitch)*Math.sin(yaw),distance*Math.sin(pitch),distance*Math.cos(pitch)*Math.cos(yaw));camera.lookAt(0,.05,0);renderer.render(scene,camera);canvas.dataset.draws=String(++draws)}
  function resize(){const {width,height}=canvas.getBoundingClientRect();if(!width||!height)return;renderer.setSize(width,height,false);camera.aspect=width/height;camera.updateProjectionMatrix();render()}
  const observer=new ResizeObserver(resize);observer.observe(canvas);
  function buffer(object,values,normals){
    let geometry=object.geometry,position=geometry.getAttribute('position');
    if(!position||position.array.length!==values.length){geometry.dispose();geometry=new THREE.BufferGeometry();object.geometry=geometry;geometry.setAttribute('position',new THREE.Float32BufferAttribute(values,3));if(normals)geometry.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3))}
    else{position.array.set(values);position.needsUpdate=true;if(normals){geometry.attributes.normal.array.set(normals);geometry.attributes.normal.needsUpdate=true}}
    geometry.computeBoundingSphere();
  }
  function show(frame){
    const {item}=frame,thickness=paperThickness(item),offsets=layerDisplacements(item.faces,thickness),positions=[[],[]],normals=[[],[]],edges=[];
    item.faces.forEach((face,fi)=>{
      const n=faceNormal(face),offset=offsets[fi];
      const point=(p,sign)=>[p[0]+offset[0]+n[0]*thickness*.5*sign,p[2]+offset[2]+n[2]*thickness*.5*sign,p[1]+offset[1]+n[1]*thickness*.5*sign];
      for(let side=0;side<2;side++){
        const sign=side===0?1:-1,vertices=face.map(p=>point(p,sign));
        for(let i=1;i<face.length-1;i++)for(const k of [0,i+1,i]){positions[side].push(...vertices[k]);normals[side].push(n[0]*sign,n[2]*sign,n[1]*sign)}
      }
      for(let i=0;i<face.length;i++)edges.push(...point(face[i],1.1),...point(face[(i+1)%face.length],1.1));
    });
    meshes.forEach((mesh,i)=>{mesh.material.color.set(i===0?item.front:item.back);buffer(mesh,positions[i],normals[i])});buffer(lines,edges);
    paper.rotation.order='YXZ';paper.rotation.set(frame.pose[0],frame.pose[1],0);canvas.dataset.step=String(frame.index);canvas.dataset.progress=String(frame.progress);render();
  }
  const pointers=new Map(),events=[];
  function on(type,fn,options){canvas.addEventListener(type,fn,options);events.push([type,fn,options])}
  on('pointerdown',e=>{canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,[e.clientX,e.clientY]);canvas.focus()});
  on('pointermove',e=>{
    const before=pointers.get(e.pointerId);if(!before)return;
    const next=[e.clientX,e.clientY],other=[...pointers.entries()].find(([id])=>id!==e.pointerId)?.[1];
    if(other){const old=Math.hypot(before[0]-other[0],before[1]-other[1]),now=Math.hypot(next[0]-other[0],next[1]-other[1]);if(now>4)distance=Math.max(2.4,Math.min(9,distance*old/now))}
    else{yaw-=(next[0]-before[0])*.009;pitch=Math.max(-1.5,Math.min(1.5,pitch+(next[1]-before[1])*.009))}
    pointers.set(e.pointerId,next);render();
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])on(type,e=>pointers.delete(e.pointerId));
  on('wheel',e=>{e.preventDefault();distance=Math.max(2.4,Math.min(9,distance*Math.exp(e.deltaY*.001)));render()},{passive:false});
  on('contextmenu',e=>e.preventDefault());
  on('keydown',e=>{const actions={ArrowLeft:()=>yaw-=.15,ArrowRight:()=>yaw+=.15,ArrowUp:()=>pitch=Math.min(1.5,pitch+.15),ArrowDown:()=>pitch=Math.max(-1.5,pitch-.15),'+':()=>distance=Math.max(2.4,distance-.3),'-':()=>distance=Math.min(9,distance+.3)};if(actions[e.key]){e.preventDefault();actions[e.key]();render()}});
  resize();
  return {show,reset(){yaw=.12;pitch=1.03;distance=4.8;render()},dispose(){disposed=true;observer.disconnect();events.forEach(args=>canvas.removeEventListener(...args));paper.children.forEach(o=>o.geometry.dispose());materials.forEach(m=>m.dispose());lineMaterial.dispose();renderer.dispose();renderer.forceContextLoss();pointers.clear()}};
}
