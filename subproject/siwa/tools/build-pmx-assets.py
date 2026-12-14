"""Convert PMX geometry into local render buffers and fitted stocking cross-sections."""
import json,base64,struct
from pathlib import Path
import numpy as np
ROOT=Path(__file__).resolve().parents[1]/'site/www.bilibilitoy.com/toy/tangxintang11/63138007612416-v84983'
def read_pmx(path):
 with path.open('rb') as f:
  if f.read(4)!=b'PMX ':raise ValueError('Expected PMX model')
  f.read(4);header=f.read(f.read(1)[0]);encoding='utf-16-le' if header[0]==0 else 'utf-8'
  def integer():return struct.unpack('<i',f.read(4))[0]
  def text():return f.read(integer()).decode(encoding)
  def index(size):return int.from_bytes(f.read(size),'little',signed=True)
  for _ in range(4):text()
  vertices=[]
  for _ in range(integer()):
   position=struct.unpack('<3f',f.read(12));normal=struct.unpack('<3f',f.read(12));uv=struct.unpack('<2f',f.read(8));vertices.append((position,normal,uv))
   f.read(16*header[1]);deform=f.read(1)[0];bone=header[5]
   f.read({0:bone,1:2*bone+4,2:4*bone+16,3:2*bone+40,4:4*bone+16}[deform]);f.read(4)
  faces=[int.from_bytes(f.read(header[2]),'little') for _ in range(integer())]
  textures=[text() for _ in range(integer())];materials=[];offset=0
  for _ in range(integer()):
   name=text();text();f.read(16+12+4+12+1+16+4);texture=index(header[3]);index(header[3]);f.read(1);shared=f.read(1)[0];f.read(1 if shared else header[3]);text();count=integer()
   materials.append(dict(name=name,start=offset,count=count,texture=textures[texture] if texture>=0 else None));offset+=count
 return dict(vertices=vertices,faces=faces,materials=materials)
source=ROOT/'models/rio/Rio_Uniform_Free_v1.0.pmx'
j=read_pmx(source);vertices=j['vertices'];positions=np.array([v[0] for v in vertices],dtype=float);uv=np.array([v[2] for v in vertices],dtype='<f4');faces=np.array(j['faces'],dtype='<u4')
def smooth(a,b,x):
 t=np.clip((x-a)/(b-a),0,1);return t*t*(3-2*t)
# Preserve every PMX proportion: a 180-degree facing rotation and uniform scale only.
positions[:,0]*=-.27;positions[:,2]*=-.27;positions[:,1]*=.27
# Retain the original PMX triangle topology; remove only the original skirt.
keep=[k for k,m in enumerate(j["materials"]) if m["name"]!="Skirt"]
print(j["materials"][-1])
ids=sorted(set(int(v) for k in keep for v in faces[j['materials'][k]['start']:j['materials'][k]['start']+j['materials'][k]['count']]))
lookup=np.full(len(vertices),-1,dtype=int);lookup[ids]=np.arange(len(ids));materials=[];ix=[]
for k in keep:
 m=j['materials'][k];start=len(ix);ix.extend(lookup[faces[m['start']:m['start']+m['count']]].tolist());materials.append(dict(name=m['name'],start=start,count=m['count'],texture=m['texture'].replace('\\','/') if m['texture'] else None))
def pack(a,t):return base64.b64encode(np.asarray(a,dtype=t).tobytes()).decode()
# Intersect horizontal slices with the actual PMX leg surface.
m=j['materials'][9];tri=positions[faces[m['start']:m['start']+m['count']].reshape(-1,3)]
H,A=257,128;charts=[];centers=[];envelopes=[]
for row,y in enumerate(np.linspace(.009,3.92,H)):
 cut=tri[(tri[:,:,1].min(1)<=y)&(tri[:,:,1].max(1)>=y)]
 segments=[]
 for t in cut:
  hits=[]
  for k,l in [(0,1),(1,2),(2,0)]:
   if (t[k,1]<=y<t[l,1]) or (t[l,1]<=y<t[k,1]):
    q=t[k]+(t[l]-t[k])*(y-t[k,1])/(t[l,1]-t[k,1]);hits.append(q[[0,2]])
  if len(hits)==2:segments.append(hits)
 seg=np.array(segments)
 if not len(seg):
  if row:charts.append(charts[-1]);centers.append(centers[-1]);envelopes.append(envelopes[-1]);continue
  raise RuntimeError('No lower PMX slice')
 flat=seg.reshape(-1,2);envelopes.append([max(abs(flat[:,0])),max(flat[:,1]),min(flat[:,1])])
 ring=[];cs=[]
 for side in [-1,1]:
  half=flat[flat[:,0]*side>=0];cx=(half[:,0].min()+half[:,0].max())/2;cz=(half[:,1].min()+half[:,1].max())/2
  cs.append([cx,cz]);origin=np.array([cx,cz]);local=seg[seg.mean(1)[:,0]*side>=0];d=local[:,1]-local[:,0];q=local[:,0]-origin
  samples=[]
  for col in range(A):
   a=(col/A-.5)*np.pi*2;ray=np.array([np.sin(a),np.cos(a)]);den=ray[0]*d[:,1]-ray[1]*d[:,0]
   valid=abs(den)>1e-10;t=np.divide(q[:,0]*d[:,1]-q[:,1]*d[:,0],den,out=np.zeros(len(d)),where=valid)
   f=np.divide(q[:,0]*ray[1]-q[:,1]*ray[0],den,out=np.zeros(len(d)),where=valid)
   good=valid&(t>0)&(f>=-1e-5)&(f<=1+1e-5);hit=t[good]
   radius=float(hit.max()) if len(hit) else .01
   # Stop medial rays at the shared seam of the two charts.
   if ray[0]*side<0:radius=min(radius,abs(cx/ray[0]))
   samples.append([cx+radius*ray[0],y,cz+radius*ray[1]])
  ring.append(samples)
 charts.append(ring);centers.append(cs)
root=ROOT;out=root/'models/rio';out.mkdir(parents=True,exist_ok=True)
asset=dict(author='QingJiao',name='Tsukatsuki_Rio',position=pack(positions[ids],'<f4'),uv=pack(uv[ids],'<f4'),index=pack(ix,'<u4'),materials=materials,charts=pack(charts,'<f4'),centers=pack(centers,'<f4'),envelopes=pack(envelopes,'<f4'),rows=H,columns=A)
(root/'js/pmx-data.js').write_text('window.PMX_MODEL_DATA='+json.dumps(asset,separators=(',',':'))+';')
print('PMX vertices',len(ids),'triangles',len(ix)//3,'fit slices',len(charts))
