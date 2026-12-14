'use strict';
// Units are scene units, kilograms and seconds. Zero inverse mass pins a node.
// A strand, a triangulated sheet and a stitched seam use the same edge list.
class FabricDynamics {
 constructor(position,inverseMass){
  if(position.length!==3*inverseMass.length)throw new RangeError('particle count');
  this.position=position;
  this.previous=position.slice();
  this.inverseMass=inverseMass;
  this.edges=[];
  this.faces=[];this.cells=[];
 }
 connect(i,j,compliance=0,length){
  const p=this.position,a=3*i,b=3*j;
  if(i===j||!Number.isInteger(i)||!Number.isInteger(j)||Math.min(i,j)<0||
     Math.max(a,b)>=p.length||compliance<0)throw new RangeError('invalid constraint');
  length??=Math.hypot(p[a]-p[b],p[a+1]-p[b+1],p[a+2]-p[b+2]);
  this.edges.push({a,b,compliance,length,lambda:0});
  return this;
 }
 // Twice the signed-free area is convenient for a triangle in 3D.
 area(p,a,b,c){
  const x=p[b]-p[a],y=p[b+1]-p[a+1],z=p[b+2]-p[a+2];
  const u=p[c]-p[a],v=p[c+1]-p[a+1],w=p[c+2]-p[a+2];
  const nx=y*w-z*v,ny=z*u-x*w,nz=x*v-y*u;
  return Math.sqrt(nx*nx+ny*ny+nz*nz);
 }
 triangle(i,j,k,compliance=0){
  const a=3*i,b=3*j,c=3*k,length=this.area(this.position,a,b,c);
  if(!(length>1e-12)||!(compliance>=0))throw new RangeError('invalid triangle');
  this.faces.push({a,b,c,compliance,length,lambda:0});
  return this;
 }
 solveArea(f,dt){
  const p=this.position,{a,b,c}=f,m=this.inverseMass;
  const x=p[b]-p[a],y=p[b+1]-p[a+1],z=p[b+2]-p[a+2];
  const u=p[c]-p[a],v=p[c+1]-p[a+1],w=p[c+2]-p[a+2];
  let l=y*w-z*v,r=z*u-x*w,t=x*v-y*u;
  const area=Math.sqrt(l*l+r*r+t*t);
  if(area<1e-12||f.length<1e-12)return;
  l/=area;r/=area;t/=area;
  // Gradients at b,c are AC x N and N x AB. Their negative sum gives a.
  const bx=v*t-w*r,by=w*l-u*t,bz=u*r-v*l;
  const cx=r*z-t*y,cy=t*x-l*z,cz=l*y-r*x;
  const ax=-bx-cx,ay=-by-cy,az=-bz-cz;
  const wa=m[a/3],wb=m[b/3],wc=m[c/3];
  const mass=wa*(ax*ax+ay*ay+az*az)+wb*(bx*bx+by*by+bz*bz)+wc*(cx*cx+cy*cy+cz*cz);
  if(mass<1e-14)return;
  const alpha=f.compliance*f.length/(dt*dt);
  const dl=(f.length-area-alpha*f.lambda)/(mass+alpha);
  f.lambda+=dl;
  p[a]+=dl*wa*ax;p[a+1]+=dl*wa*ay;p[a+2]+=dl*wa*az;
  p[b]+=dl*wb*bx;p[b+1]+=dl*wb*by;p[b+2]+=dl*wb*bz;
  p[c]+=dl*wc*cx;p[c+1]+=dl*wc*cy;p[c+2]+=dl*wc*cz;
 }
 // Nonlocal point contacts. Rest-space exclusion keeps adjacent stitches
 // from inflating. Reuse a linked-cell hash over all fixed substeps.
 separate(rest,spacing){
  if(!(spacing>0))return 0;
  const p=this.position,m=this.inverseMass,n=m.length;
  if(!this.head){
   this.head=new Int32Array(1<<Math.ceil(Math.log2(Math.max(128,4*n))));
   this.next=new Int32Array(n);
  }
  const {head,next}=this,mask=head.length-1,sq=spacing*spacing;
  head.fill(-1);
  let contacts=0;
  for(let i=0;i<n;i++){
   const a=i*3,X=Math.floor(p[a]/spacing),Y=Math.floor(p[a+1]/spacing),Z=Math.floor(p[a+2]/spacing);
   const cell=X+Y*113+Z*7919;
   for(let iz=-1;iz<=1;iz++)for(let iy=-1;iy<=1;iy++)for(let ix=-1;ix<=1;ix++){
    for(let j=head[(cell+ix+iy*113+iz*7919)&mask];j!==-1;j=next[j]){
     const b=j*3;
     let dx=p[a]-p[b],dy=p[a+1]-p[b+1],dz=p[a+2]-p[b+2],d2=dx*dx+dy*dy+dz*dz;
     if(d2>=sq||! (m[i]+m[j]))continue;
     const x=rest[a]-rest[b],y=rest[a+1]-rest[b+1],z=rest[a+2]-rest[b+2],r2=x*x+y*y+z*z;
     if(r2<sq*9)continue;
     const d=Math.sqrt(d2);
     if(d<1e-10){dx=x;dy=y;dz=z;}
     const factor=(spacing-d)/((m[i]+m[j])*(d<1e-10?Math.sqrt(r2):d));
     p[a]+=dx*factor*m[i];p[a+1]+=dy*factor*m[i];p[a+2]+=dz*factor*m[i];
     p[b]-=dx*factor*m[j];p[b+1]-=dy*factor*m[j];p[b+2]-=dz*factor*m[j];
     contacts++;
    }
   }
   next[i]=head[cell&mask];head[cell&mask]=i;
  }
  return contacts;
 }
 // Signed six-times volume avoids a divide by six and detects inversions.
 tetrahedron(i,j,k,l,compliance=0){
  const ids=[i,j,k,l];
  if(new Set(ids).size!==4||ids.some(n=>!Number.isInteger(n)||n<0||n>=this.inverseMass.length)||!(compliance>=0))throw Error('invalid tetrahedron');
  const cell={ids,compliance,lambda:0,gradient:new Float64Array(12)};
  cell.rest=this.volume(cell);
  if(Math.abs(cell.rest)<1e-12)throw Error('flat tetrahedron');
  this.cells.push(cell);return this;
 }
 volume(cell){
  const p=this.position,[i,j,k,l]=cell.ids,a=3*i,b=3*j,c=3*k,d=3*l;
  const g=cell.gradient;
  for(let r=0;r<3;r++){
   const s=(r+1)%3,t=(r+2)%3;
   const u=p[b+s]-p[a+s],v=p[b+t]-p[a+t],x=p[c+s]-p[a+s],y=p[c+t]-p[a+t],m=p[d+s]-p[a+s],n=p[d+t]-p[a+t];
   g[3+r]=x*n-y*m;g[6+r]=m*v-n*u;g[9+r]=u*y-v*x;
   g[r]=-g[3+r]-g[6+r]-g[9+r];
  }
  return (p[b]-p[a])*g[3]+(p[b+1]-p[a+1])*g[4]+(p[b+2]-p[a+2])*g[5];
 }
 solveCell(cell,dt){
  const error=this.volume(cell)-cell.rest,g=cell.gradient,alpha=cell.compliance/(dt*dt);
  let mass=0;
  for(let i=0;i<12;i++)mass+=this.inverseMass[cell.ids[Math.floor(i/3)]]*g[i]*g[i];
  if(mass<1e-18)return;
  const change=(-error-alpha*cell.lambda)/(mass+alpha);
  cell.lambda+=change;
  for(let i=0;i<4;i++){
   const id=cell.ids[i];
   for(let j=0;j<3;j++)this.position[3*id+j]+=g[3*i+j]*change*this.inverseMass[id];
  }
 }
 step(dt,{acceleration=[0,-9.81,0],damping=2,iterations=5,project}={}){
  if(!(dt>0))return;
  const p=this.position,old=this.previous,w=this.inverseMass,decay=Math.exp(-dt*damping);
  for(let i=0;i<p.length;i++){
   const x=p[i];
   if(w[Math.floor(i/3)])p[i]+=(x-old[i])*decay+acceleration[i%3]*dt*dt;
   old[i]=x;
  }
  this.solve(dt,iterations,project);
 }
 // Project an externally predicted pose, without integrating it a second time.
 solve(dt,iterations=3,project){
  if(!(dt>0))return;
  const p=this.position,w=this.inverseMass;
  for(const edge of this.edges)edge.lambda=0;
  for(const face of this.faces)face.lambda=0;
  for(const cell of this.cells)cell.lambda=0;
  for(let pass=0;pass<iterations;pass++){
   for(const e of this.edges){
    const {a,b}=e,wa=w[a/3],wb=w[b/3],alpha=e.compliance/(dt*dt);
    if(!wa&&!wb)continue;
    const x=p[a]-p[b],y=p[a+1]-p[b+1],z=p[a+2]-p[b+2],len=Math.sqrt(x*x+y*y+z*z);
    if(len<1e-8)continue;
    const change=(e.length-len-alpha*e.lambda)/(wa+wb+alpha);
    e.lambda+=change;
    for(let k=0;k<3;k++){
     const correction=(p[a+k]-p[b+k])*change/len;
     p[a+k]+=wa*correction;p[b+k]-=wb*correction;
    }
   }
   for(const f of this.faces)this.solveArea(f,dt);
   for(const c of this.cells)this.solveCell(c,dt);
   if(project)for(let i=0;i<w.length;i++)if(w[i])project(p,i*3);
  }
 }
 // A moving rest surface supplies the edge metric. A diagonal resists
 // shear, and second neighbours resist folding across a single stitch.
 static patch(nodes,owner){
  const count=nodes.length,rest=new Float64Array(3*count);
  const solver=new FabricDynamics(rest.slice(),new Float32Array(count));
  const ids=new Map(nodes.map((n,i)=>[n.index,i]));
  function measure(){
   let moved=false;
   for(let i=0;i<count;i++){
    const n=nodes[i],src=(n.leg||owner).rest,k=3*n.index;
    for(let j=0;j<3;j++){
     if(rest[i*3+j]===src[k+j])continue;
     rest[i*3+j]=src[k+j];moved=true;
    }
   }
   return moved;
  }
  measure();
  solver.position.set(rest);
  for(let i=0;i<count;i++){
   const n=nodes[i];
   solver.inverseMass[i]=Math.min(1,.025+n.weight*12);
   for(const j of n.nb)if(j>i){
    const longitudinal=n.row!==nodes[j].row;
    solver.connect(i,j,longitudinal?.00044:.00072);
    solver.edges[solver.edges.length-1].axis=longitudinal?'warp':'weft';
   }
   if(n.copies)continue;
   const stride=owner.U+1,col=n.index%stride;
   const b=ids.get(n.row*stride+(col+1)%owner.U),c=ids.get(n.index+stride);
   const d=ids.get((n.row+1)*stride+(col+1)%owner.U);
   if(b!==undefined&&c!==undefined&&d!==undefined){
    if(solver.area(rest,3*i,3*b,3*d)>1e-10)solver.triangle(i,b,d,.0024);
    if(solver.area(rest,3*i,3*d,3*c)>1e-10)solver.triangle(i,d,c,.0024);
   }
   for(const [u,v,c] of [[1,1,.0026],[-1,1,.0026],[2,0,.003],[0,2,.0024]]){
    const j=ids.get((n.row+v)*stride+(col+u+owner.U)%owner.U);
    if(j!==undefined){
     solver.connect(i,j,c);
     if(!u||!v)solver.edges.at(-1).bend=c;
    }
   }
  }
  let warp,weft,bend;
  solver.predict=(dt,mass,stiffness,settings={})=>{
   const moved=measure();
   const p=solver.position;
   for(let i=0;i<count;i++){
    const n=nodes[i],k=i*3;
    p[k]=rest[k]+n.dx+n.vx*dt;
    p[k+1]=rest[k+1]+n.dy+n.vy*dt;
    p[k+2]=rest[k+2]+n.dz+n.vz*dt;
   }
   // Pose interpolation runs once per display frame. Keep its metric
   // for all subsequent physics substeps unless a stitch actually moved.
   if(moved){
    for(const e of solver.edges){
     const {a,b}=e,x=rest[a]-rest[b],y=rest[a+1]-rest[b+1],z=rest[a+2]-rest[b+2];
     e.length=Math.sqrt(x*x+y*y+z*z);
    }
    for(const f of solver.faces)f.length=solver.area(rest,f.a,f.b,f.c);
   }
   if(bend!==settings.bend){
    bend=settings.bend;
    for(const e of solver.edges)if(e.bend)e.compliance=e.bend/(bend||1);
   }
   if(warp!==settings.warp||weft!==settings.weft){
    warp=settings.warp;weft=settings.weft;
    for(const e of solver.edges)if(e.axis)
     e.compliance=(e.axis==='warp'?.00044:.00072)/(settings[e.axis]||1);
   }
   // Scaling the timestep here affects only compliance / dt².
   solver.solve(dt*Math.sqrt(stiffness/mass),2);
   solver.contacts=solver.separate(rest,settings.spacing??.008);
   for(let i=0;i<count;i++){
    const n=nodes[i],k=i*3;
    n.vx=(p[k]-rest[k]-n.dx)/dt;
    n.vy=(p[k+1]-rest[k+1]-n.dy)/dt;
    n.vz=(p[k+2]-rest[k+2]-n.dz)/dt;
   }
  };
  return solver;
 }
 // Signed distance to a polar polygon interpolated between two posed
 // sections. Search outward from the incident sector. The perpendicular
 // distance to the sector boundary bounds all unvisited segments.
 static sectionDistance(x,z,lo,hi,t,out){
  const bin=(Math.atan2(x,z)/Math.PI+1)*64;
  const k=Math.floor(bin)&127,r2=x*x+z*z;
  let best=Infinity,dx=0,dz=0,sign=1;
  for(let m=0;m<=64;m++){
   if(m>1&&r2*sectorBound[Math.min(m-1,32)]>best)break;
   for(let a=m===0?0:-m;a<=m;a+=m*2||1){
    const j=(k+a)&127,b=(j+1)&127;
    const ra=lo[j]+(hi[j]-lo[j])*t,rb=lo[b]+(hi[b]-lo[b])*t;
    const ax=ra*polarX[j],az=ra*polarZ[j],ex=rb*polarX[b]-ax,ez=rb*polarZ[b]-az;
    const px=x-ax,pz=z-az;
    if(!m)sign=ex*pz-ez*px>=0?1:-1;
    const u=Math.max(0,Math.min(1,(px*ex+pz*ez)/Math.max(1e-15,ex*ex+ez*ez)));
    const vx=px-u*ex,vz=pz-u*ez,d=vx*vx+vz*vz;
    if(d<best){best=d;dx=vx;dz=vz;}
   }
  }
  const dist=sign*Math.sqrt(best);
  out[0]=Math.abs(dist)>1e-8?dx/dist:polarX[k];
  out[1]=Math.abs(dist)>1e-8?dz/dist:polarZ[k];
  return dist;
 }
 // Local 3D distance in the contact band of the posed leg. Reuse all
 // temporary vectors. Triangles are ordered with outward facing normals.
 static makeSurfaceQuery(three){
  const vector=()=>new three.Vector3(),q=vector(),hit=vector(),closest=vector();
  const a=vector(),b=vector(),c=vector(),d=vector(),normal=vector();
  const tri=new three.Triangle(),out={distance:0,normal:vector()};
  let best;
  function sample(row,k,target){
   const r=row.radial[k];
   target.set(row.cx+r*polarX[k],row.y,row.cz+r*polarZ[k]);
  }
  function check(p0,p1,p2){
   tri.a=p0;tri.b=p1;tri.c=p2;
   tri.closestPointToPoint(q,hit);
   const d2=q.distanceToSquared(hit);
   if(d2<best){
    best=d2;closest.copy(hit);tri.getNormal(normal);
   }
  }
  return (rows,row,sector,x,y,z)=>{
   q.set(x,y,z);best=Infinity;
   for(let j=Math.max(0,row-1);j<=Math.min(rows.length-2,row+1);j++){
    const lo=rows[j],hi=rows[j+1];
    const dy=Math.max(lo.y-y,y-hi.y,0);
    if(dy*dy>=best)continue;
    const mid=j===row?sector:Math.floor((Math.atan2(x-lo.cx,z-lo.cz)/Math.PI+1)*64);
    for(let t=-1;t<=1;t++){
     const k=(mid+t)&127,k1=(k+1)&127;
     sample(lo,k,a);sample(lo,k1,b);sample(hi,k,c);sample(hi,k1,d);
     check(a,b,d);check(a,d,c);
    }
   }
   const dir=out.normal.subVectors(q,closest);
   out.distance=Math.sqrt(best)*(dir.dot(normal)<0?-1:1);
   if(best>1e-14)dir.multiplyScalar(1/out.distance);else dir.copy(normal);
   return out;
  };
 }
 // Find the height of the two shoulders by preserving the sum of
 // cross-sectional areas, pi * (r + displacement)^2, over the band.
 static cuffProfile(target,radii,center,width,load){
  let A=0,B=0,C=0;
  const lo=Math.max(0,Math.floor(center-5*width)),hi=Math.min(target.length-1,Math.ceil(center+5*width));
  target.fill(0);
  if(!load)return;
  for(let j=lo;j<=hi;j++){
   const x=(j-center)/width,g=Math.exp(-x*x);
   const h=Math.exp(-.22*x*x)-g,r=radii[j],pinch=-load*g;
   A+=h*h;B+=2*(r+pinch)*h;C+=pinch*(2*r+pinch);
   target[j]=pinch;
  }
  const scale=-2*C/Math.max(1e-10,B+Math.sqrt(Math.max(0,B*B-4*A*C)));
  for(let j=lo;j<=hi;j++){
   const x=(j-center)/width;
   target[j]+=scale*(Math.exp(-.22*x*x)-Math.exp(-x*x));
  }
 }
 // Local Euler spring stencil for a dense, attached garment.
 static drive(n,x,y,z,ax,ay,az,spring,coupling,dt,drag){
  n.vx=(n.vx+((x*n.weight-n.dx)*spring+ax*coupling)*dt)*drag;
  n.vy=(n.vy+((y*n.weight-n.dy)*spring+ay*coupling)*dt)*drag;
  n.vz=(n.vz+((z*n.weight-n.dz)*spring+az*coupling)*dt)*drag;
 }
}
const polarX=Float64Array.from({length:128},(_,i)=>Math.sin((i-64)*Math.PI/64));
const polarZ=Float64Array.from({length:128},(_,i)=>Math.cos((i-64)*Math.PI/64));
const sectorBound=Float64Array.from({length:33},(_,i)=>Math.sin(i*Math.PI/64)**2);
if(typeof module!=='undefined')module.exports=FabricDynamics;
