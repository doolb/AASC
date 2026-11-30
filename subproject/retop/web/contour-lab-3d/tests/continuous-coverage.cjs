const assert=require('node:assert/strict'),E=require('../engine.js')(),P=require('../lingpai-guide-profile.js');
const m=require('../reference-assembly.js')(E).build(P.assembly,{lo:[0,0,0],hi:[1,1,1]}),tri=E.triangulate(m);
function hit(x,y){let count=0;for(const f of tri.faces){const [a,b,c]=f.map(i=>tri.vertices[i]),d=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1]);if(Math.abs(d)<1e-10)continue;const u=((b[1]-c[1])*(x-c[0])+(c[0]-b[0])*(y-c[1]))/d,v=((c[1]-a[1])*(x-c[0])+(a[0]-c[0])*(y-c[1]))/d;if(u>=-1e-9&&v>=-1e-9&&u+v<=1+1e-9)count++;}return count;}
for(const p of [[.5,.5],[.5,.8],[.5,.9],[.11,.66],[.89,.66],[.34,.72],[.66,.72]])assert.ok(hit(...p)>=2,`正背射线未覆盖 ${p}`);
assert.equal(hit(.01,.01),0,'不得把外轮廓凹区扩成包围盒');console.log('PASS 中央/卷纹正背覆盖及外部留空');
