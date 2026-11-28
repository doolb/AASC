"""官方 MeshVAE 冻结诊断：只包装推理和审计，不改模型或提取器。"""
from pathlib import Path
from collections import defaultdict,Counter
from contextlib import nullcontext
import sys,json,time,random,hashlib,traceback,shutil
import numpy as np
import torch
import trimesh
from omegaconf import OmegaConf

ROOT=Path('/content/meshvae-public-characters')
OUT=ROOT/'result'
OUT.mkdir(exist_ok=True)
sys.path.insert(0,str(ROOT/'official'))
from meshflow.models.meshflow_vae import build_mesh_model
from meshflow.utils.mesh import Mesh,extract_mesh_from_verts_normals_edges
from inference_vae import select_latents_by_mask

def sha(path):
    with open(path,'rb') as stream: return hashlib.file_digest(stream,'sha256').hexdigest()

def save_json(path,data):
    Path(path).write_text(json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False))

def audit(vertices,faces):
    v=np.asarray(vertices);f=np.asarray(faces,dtype=np.int64).reshape(-1,3)
    edges=defaultdict(list)
    for idx,face in enumerate(f):
        for a,b in zip(face,np.roll(face,-1)):
            edges[tuple(sorted((int(a),int(b))))].append((int(a),int(b),idx))
    incidence=Counter(len(x) for x in edges.values())
    conflict=sum(len(x)==2 and x[0][:2]==x[1][:2] for x in edges.values())
    canonical={tuple(sorted(face.tolist())) for face in f}
    area=np.linalg.norm(np.cross(v[f[:,1]]-v[f[:,0]],v[f[:,2]]-v[f[:,0]]),axis=-1)/2 if len(f) else np.array([])
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    pairs=np.asarray(list(edges),dtype=np.int64).reshape(-1,2)
    graph=coo_matrix((np.ones(len(pairs)),(pairs[:,0],pairs[:,1])),shape=(len(v),len(v)))
    components=int(connected_components(graph,directed=False,return_labels=False)) if len(v) else 0
    return dict(vertices=len(v),triangles=len(f),finite_vertices=bool(np.isfinite(v).all()),
        edge_incidence={str(k):int(n) for k,n in sorted(incidence.items())},boundary_edges=incidence[1],
        nonmanifold_edges=sum(n for k,n in incidence.items() if k>2),winding_conflict_edges=int(conflict),
        duplicate_faces=len(f)-len(canonical),degenerate_faces=int((area<1e-12).sum()),
        unreferenced_vertices=len(v)-len(np.unique(f)),vertex_components=components,
        closed_oriented_edge_manifold=bool(len(f)>0 and set(incidence)=={2} and conflict==0 and len(f)==len(canonical) and np.all(area>=1e-12)),
        note='Edge-manifold checks only; self-intersections and vertex-link manifoldness not certified.')

def read_obj(path):
    vertices,faces=[],[]
    for line in Path(path).read_text().splitlines():
        p=line.split()
        if p and p[0]=='v': vertices.append([float(x) for x in p[1:4]])
        if p and p[0]=='f': faces.append([int(x.split('/')[0])-1 for x in p[1:4]])
    return np.asarray(vertices),np.asarray(faces,dtype=np.int64)

def face_set(faces): return {tuple(sorted(map(int,f))) for f in faces}

def preview(meshes,names,path):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection
    meshes=[m.copy() for m in meshes]
    for m in meshes: m.vertices=np.asarray(m.vertices)[:,[0,2,1]]
    vertices=np.concatenate([np.asarray(m.vertices) for m in meshes if len(m.vertices)])
    center=(vertices.min(0)+vertices.max(0))/2;radius=float(np.ptp(vertices,axis=0).max())*.55
    fig=plt.figure(figsize=(5*len(meshes),18))
    for row,(elev,azim,label) in enumerate([(0,-90,'Front'),(0,0,'Side'),(90,-90,'Top'),(0,90,'Back'),(25,-55,'Oblique')]):
        for col,(mesh,name) in enumerate(zip(meshes,names)):
            ax=fig.add_subplot(5,len(meshes),row*len(meshes)+col+1,projection='3d')
            ax.add_collection3d(Poly3DCollection(mesh.vertices[mesh.faces],facecolor=['#7bc3df','#8ccb89','#eab672'][col],edgecolor='#333333',linewidth=.13))
            ax.set(xlim=(center[0]-radius,center[0]+radius),ylim=(center[1]-radius,center[1]+radius),zlim=(center[2]-radius,center[2]+radius))
            ax.set_box_aspect((1,1,1));ax.view_init(elev,azim);ax.set_axis_off()
            ax.set_title(f'{label}: {name}\n{len(mesh.vertices)}v / {len(mesh.faces)}f',fontsize=9)
    fig.suptitle('Official frozen MeshVAE reconstruction | Same camera and scale | No repair',fontsize=12)
    fig.tight_layout(rect=(0,0,1,.98));fig.savefig(path,dpi=110);plt.close(fig)

def fixed_seed():
    random.seed(42);np.random.seed(42);torch.manual_seed(42);torch.cuda.manual_seed_all(42)

def torch_cpu(value):
    return {k:(v.detach().cpu() if isinstance(v,torch.Tensor) else v) for k,v in value.items()}

@torch.inference_mode()
def main():
    config=OmegaConf.load(ROOT/'config.yaml')
    bundle=Path('/content/meshflow-official-bundle/model.pth')
    assert sha(bundle)=='5eee8cead25a85a8fd65f7a7bf972d6677d1584586326fb06a77e900cfc67f60'
    assert torch.cuda.is_available()
    torch.set_num_threads(2)
    torch.backends.cuda.matmul.allow_tf32=False
    report=dict(official_commit='55f56f60e1bbf98d1c1991670ac998094d5f59ae',weights_sha256=sha(bundle),
                gpu=torch.cuda.get_device_name(0),torch=torch.__version__,fill_holes=False,repair=False,training=False,
                seed=42,dynamic_latent=True,tf32=False,samples=[],oracle=[])
    cfg=OmegaConf.to_container(config.system.mesh_model,resolve=True)
    cfg['pretrained_model_name_or_path']=str(bundle)
    original_load=torch.load
    def mapped_load(*args,**kwargs):
        kwargs.update(mmap=True,weights_only=True)
        return original_load(*args,**kwargs)
    torch.load=mapped_load
    start=time.monotonic()
    try: model=build_mesh_model(cfg).cuda().eval()
    finally: torch.load=original_load
    report['load_seconds']=time.monotonic()-start
    report['parameters']=sum(p.numel() for p in model.parameters())
    print('VAE_LOADED',report['parameters'],report['load_seconds'],flush=True)
    manifest=json.loads((ROOT/'input-manifest.json').read_text())
    for item in manifest:
        name=item['id'];path=ROOT/item['path'];folder=OUT/name;folder.mkdir(exist_ok=True)
        assert sha(path)==item['input_sha256']
        shutil.copyfile(path,folder/'source-original.obj')
        rawv,rawf=read_obj(path)
        raw=trimesh.Trimesh(vertices=rawv,faces=rawf,process=False)
        fixed_seed()
        mesh=Mesh.load_mesh(str(path),normalize=False,preprocess=True)
        center=(mesh.verts.min(0).values+mesh.verts.max(0).values)/2
        radius=torch.linalg.norm(mesh.verts-center,dim=-1).max()
        mesh.normalize(normalize_by='bsphere',size=2)
        mesh.to_trimesh().export(folder/'source-preprocessed-normalized.obj')
        source_audit=audit(mesh.verts.numpy(),mesh.faces.numpy())
        # 真实边和真实法线绕过神经网络，独立检查官方提取器。
        oracle=extract_mesh_from_verts_normals_edges(mesh.verts,mesh.v_nrm,mesh.edges,fill_holes=False)
        oracle.to_trimesh().export(folder/'oracle-true-edges.obj')
        expected=face_set(mesh.faces.numpy());actual=face_set(oracle.faces.numpy())
        oracle_record=dict(id=name,audit=audit(oracle.verts.numpy(),oracle.faces.numpy()),
            extra_faces=len(actual-expected),missing_faces=len(expected-actual),same_unoriented_faces=(actual==expected))
        report['oracle'].append(oracle_record)
        print('ORACLE',json.dumps(oracle_record),flush=True)
        topo=mesh.build_topology(list(config.data.topology_feats_type),int(config.data.n_verts),int(config.data.max_degree))
        batch={k:v.unsqueeze(0).cuda() if isinstance(v,torch.Tensor) else v for k,v in topo.items()}
        modes=[('fp16',False)]
        if name=='shoulder': modes += [('fp32',False),('fp16',True),('fp32',True)]
        for precision,sampling in modes:
            label=f'{precision}-'+('sample42' if sampling else 'mean')
            dest=folder/label;dest.mkdir(exist_ok=True)
            row=dict(id=name,mode=label,source=source_audit,raw_source=audit(rawv,rawf),input_sha256=sha(path),
                     posterior_sample=sampling,normalization=dict(center=center.tolist(),radius=float(radius)))
            encoded=latent=pred=None
            try:
                fixed_seed();torch.cuda.reset_peak_memory_stats();torch.cuda.synchronize();start=time.monotonic()
                context=torch.autocast('cuda',dtype=torch.float16) if precision=='fp16' else nullcontext()
                with context:
                    encoded=model.encode(model.collect_input(batch),batch['padded_verts'],sample_posterior=sampling)
                    latent=select_latents_by_mask(encoded['z'],batch['verts_mask'],model.encoder.downsample_ratio)
                    pred=model.decode(latent)
                torch.cuda.synchronize();row['encode_decode_seconds']=time.monotonic()-start
                torch.save(latent.cpu(),dest/'latent.pt');torch.save(torch_cpu(pred),dest/'decoded.pt')
                assert all(torch.isfinite(v).all() for v in pred.values()),'nonfinite decoded values'
                start=time.monotonic()
                out,verts,normals,edges=model.extract_mesh(pred,fill_holes=False,return_full=True)[0]
                torch.cuda.synchronize();row['extract_seconds']=time.monotonic()-start
                out.to_trimesh().export(dest/'reconstructed-normalized.obj')
                mapped=out.to_trimesh();mapped.vertices=mapped.vertices*float(radius)+center.numpy()
                mapped.export(dest/'reconstructed-original-scale.obj');mapped.export(dest/'reconstructed-original-scale.glb')
                row['output']=audit(out.verts.cpu().numpy(),out.faces.cpu().numpy())
                row['latent_shape']=list(latent.shape)
                valid_slots=torch.where(pred['mask'][0].squeeze(-1)>0)[0]
                predicted_edges={tuple(sorted(x)) for x in valid_slots[edges].cpu().tolist()}
                true_edges={tuple(sorted(x)) for x in mesh.edges.tolist()}
                overlap=len(predicted_edges&true_edges)
                row['edge_precision_by_slot']=overlap/max(len(predicted_edges),1)
                row['edge_recall_by_slot']=overlap/max(len(true_edges),1)
                row['edge_extra']=len(predicted_edges-true_edges);row['edge_missing']=len(true_edges-predicted_edges)
                row['predicted_valid_slots']=len(valid_slots)
                row['status']='reconstructed'
                if not sampling and precision=='fp16':
                    compare=[raw,mapped];labels=['Original','VAE mean']
                    if name=='shoulder':
                        dv,df=read_obj(ROOT/'previous-dit-candidate.obj')
                        compare.append(trimesh.Trimesh(vertices=dv,faces=df,process=False));labels.append('DiT + VAE')
                    preview(compare,labels,dest/'five-views.png')
            except Exception:
                row['status']='failed';row['exception']=traceback.format_exc();traceback.print_exc()
            finally:
                row['peak_gpu_allocated_bytes']=torch.cuda.max_memory_allocated()
                row['peak_gpu_reserved_bytes']=torch.cuda.max_memory_reserved()
                report['samples'].append(row);save_json(dest/'report.json',row);save_json(OUT/'report.json',report)
                print('RESULT',json.dumps(row,ensure_ascii=False),flush=True)
            del encoded,latent,pred
        del batch,topo
    shutil.copyfile(ROOT/'input-manifest.json',OUT/'input-manifest.json')
    shutil.copyfile(ROOT/'config.yaml',OUT/'config.yaml')
    shutil.copyfile(ROOT/'diagnostic.py',OUT/'diagnostic.py')
    print('DIAGNOSTIC_COMPLETE',len(report['samples']),flush=True)

if __name__=='__main__': main()
