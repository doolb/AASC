const test=require('node:test'),assert=require('node:assert/strict');
const js='../site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983/js/';
global.window=global;
global.location={search:'?model=pmx&view=lower'};
for(const script of ['three.min','pmx-data','pmx-character'])require(js+script+'.js');
for(const view of ['lower','full']){
 test('original shoes and texture are present in '+view+' view',t=>{
  location.search='?model=pmx&view='+view;
  delete require.cache[require.resolve(js+'pmx-character.js')];
  require(js+'pmx-character.js');
  const pmx=window.PMXCharacter,body=new THREE.Group();
  t.mock.method(THREE.TextureLoader.prototype,'load',path=>{
   const texture=new THREE.Texture();texture.name=path;return texture;
  });
  pmx.mount(body,new THREE.Scene());
  const shoes=pmx.shoes,material=PMX_MODEL_DATA.materials.find(m=>m.name==='Shoes');
  assert.equal(shoes.parent,body);
  assert.equal(shoes.material.map.name,'models/rio/textures/ClothUV_Base_color.png');
  assert.equal(shoes.geometry.index.count,material.count);
  shoes.geometry.computeBoundingBox();
  const {min,max}=shoes.geometry.boundingBox;
  assert.ok(min.x<0&&max.x>0&&min.y<0&&max.y>.5);
  assert.equal(pmx.full,view==='full');
  assert.equal(body.children[1].geometry.groups.length,view==='lower'?1:PMX_MODEL_DATA.materials.length-1);
 });
}
test('stocking follows the shoe-bound foot and clears the shin',()=>{
 for(const side of [-1,1]){
  const pmx=window.PMXCharacter;
  assert.ok(pmx.point(.5,.056,side).z<.12);
  for(const y of [.25,.72]){
   const delta=pmx.point(.5,y,side).distanceTo(pmx.point(.5,y,side,.015));
   assert.ok(Math.abs(delta-(y<.47?.0027:.015))<1e-6);
  }
 }
});
test('leg material and rest coordinates survive a knee pose',t=>{
 location.search='?model=pmx&view=lower';
 delete require.cache[require.resolve(js+'pmx-character.js')];
 require(js+'pmx-character.js');
 t.mock.method(THREE.TextureLoader.prototype,'load',()=>new THREE.Texture());
 const pmx=window.PMXCharacter,body=new THREE.Group(),skin=new THREE.ShaderMaterial();
 pmx.mount(body,new THREE.Scene(),skin);
 const mesh=body.children.find(m=>Array.isArray(m.material)&&m.material.includes(skin));
 const {position,restLeg}=mesh.geometry.attributes;
 const fixed=restLeg.array.slice(),initial=position.array.slice();
 pmx.pose({side:1,V:140,poseRows:Array.from({length:141},()=>[.02,.14])},1);
 assert.deepEqual(restLeg.array,fixed);
 assert.notDeepEqual(position.array,initial);
 for(const i of mesh.geometry.index.array){
  assert.ok(Math.abs(restLeg.getZ(i))===1);
  assert.ok(Number.isFinite(restLeg.getX(i)+restLeg.getY(i)));
 }
});
