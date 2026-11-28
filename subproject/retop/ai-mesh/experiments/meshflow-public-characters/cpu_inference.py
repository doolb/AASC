"""同一官方MeshVAE在本地CPU的独立冻结验证，不改官方模型源码。"""
from pathlib import Path
from collections import defaultdict,Counter
import argparse,ast,sys,json,time,hashlib,resource,shutil,random,platform
import numpy as np
import torch
import trimesh
from omegaconf import OmegaConf
ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT/'official'))
from meshflow.models.meshflow_vae import build_mesh_model
from meshflow.utils.mesh import Mesh
from inference_vae import select_latents_by_mask

# 只导入纯函数，避免执行旧实验的顶层目录创建和GPU入口。
tree=ast.parse((ROOT/'diagnostic.py').read_text())
selected=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in {'audit','read_obj','sha','save_json','torch_cpu'}]
exec(compile(ast.Module(body=selected,type_ignores=[]),'diagnostic-helpers','exec'))

@torch.inference_mode()
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ids',nargs='+',default=['8333_ori'])
    parser.add_argument('--weights',type=Path,default=Path('/mnt/model.pth'))
    parser.add_argument('--output',type=Path,default=ROOT/'cpu-result')
    args=parser.parse_args()
    torch.set_num_threads(2);torch.set_num_interop_threads(1)
    start=time.monotonic();out=args.output;out.mkdir(parents=True,exist_ok=True)
    assert not any((out/name).exists() for name in args.ids),'拒绝覆盖已有CPU样本'
    config=OmegaConf.load(ROOT/'config.yaml')
    cfg=OmegaConf.to_container(config.system.mesh_model,resolve=True)
    cfg['pretrained_model_name_or_path']=None
    model=build_mesh_model(cfg)
    print('CPU_MODEL_CONSTRUCTED',time.monotonic()-start,flush=True)
    bundle=args.weights
    identity=sha(bundle)
    assert identity=='5eee8cead25a85a8fd65f7a7bf972d6677d1584586326fb06a77e900cfc67f60'
    checkpoint=torch.load(bundle,map_location='cpu',mmap=True,weights_only=True)
    state=checkpoint.get('state_dict',checkpoint)
    filtered={}
    for key,value in state.items():
        for prefix in ('mesh_model.vae.','mesh_model.'):
            if key.startswith(prefix): filtered[key[len(prefix):]]=value;break
    # assign释放初始化参数，直接引用mmap中的官方参数；不改变张量值。
    model.load_state_dict(filtered,strict=True,assign=True)
    del checkpoint,state,filtered
    model.eval()
    assert all(p.device.type=='cpu' and p.dtype==torch.float32 for p in model.parameters())
    report_path=out/'report.json'
    report=json.loads(report_path.read_text()) if report_path.exists() else dict(samples=[])
    report.update(device='cpu',precision='fp32',threads=2,torch=torch.__version__,python=sys.version,processor=platform.processor(),weights_sha256=identity,parameters=sum(p.numel() for p in model.parameters()),training=False,dit_generation=False,seed=42,weight_loading='mmap + strict assign, identical state values',load_and_verify_seconds=time.monotonic()-start)
    manifest={x['id']:x for x in json.loads((ROOT/'input-manifest.json').read_text())}
    print('CPU_VAE_LOADED',report['parameters'],report['load_and_verify_seconds'],flush=True)
    for name in args.ids:
        random.seed(42);np.random.seed(42);torch.manual_seed(42)
        source=ROOT/manifest[name]['path'];assert sha(source)==manifest[name]['input_sha256']
        folder=out/name;folder.mkdir();dest=folder/'fp32-mean';dest.mkdir()
        shutil.copyfile(source,folder/'source-original.obj')
        rawv,rawf=read_obj(source)
        mesh=Mesh.load_mesh(str(source),normalize=False,preprocess=True)
        center=(mesh.verts.min(0).values+mesh.verts.max(0).values)/2
        radius=torch.linalg.norm(mesh.verts-center,dim=-1).max()
        mesh.normalize(normalize_by='bsphere',size=2)
        mesh.to_trimesh().export(folder/'source-preprocessed-normalized.obj')
        began=time.monotonic()
        topo=mesh.build_topology(list(config.data.topology_feats_type),int(config.data.n_verts),int(config.data.max_degree))
        batch={k:v.unsqueeze(0) if isinstance(v,torch.Tensor) else v for k,v in topo.items()}
        prep=time.monotonic()-began;began=time.monotonic()
        print('CPU_ENCODING',name,flush=True)
        encoded=model.encode(model.collect_input(batch),batch['padded_verts'],sample_posterior=False)
        latent=select_latents_by_mask(encoded['z'],batch['verts_mask'],model.encoder.downsample_ratio)
        pred=model.decode(latent);seconds=time.monotonic()-began
        assert all(torch.isfinite(v).all() for v in pred.values())
        torch.save(latent,dest/'latent.pt');torch.save(torch_cpu(pred),dest/'decoded.pt')
        began=time.monotonic();candidate=model.extract_mesh(pred,fill_holes=False)[0]
        extract_seconds=time.monotonic()-began
        candidate.to_trimesh().export(dest/'reconstructed-normalized.obj')
        mapped=candidate.to_trimesh();mapped.vertices=mapped.vertices*float(radius)+center.numpy()
        mapped.export(dest/'reconstructed-original-scale.obj');mapped.export(dest/'reconstructed-original-scale.glb')
        row=dict(id=name,mode='fp32-mean',status='reconstructed',source=audit(mesh.verts.numpy(),mesh.faces.numpy()),raw_source=audit(rawv,rawf),output=audit(candidate.verts.numpy(),candidate.faces.numpy()),input_sha256=sha(source),normalization=dict(center=center.tolist(),radius=float(radius)),prepare_seconds=prep,encode_decode_seconds=seconds,extract_seconds=extract_seconds,peak_rss_mib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,latent_shape=list(latent.shape),posterior_sample=False)
        report['samples'].append(row);save_json(dest/'report.json',row);save_json(report_path,report)
        print('CPU_RESULT',json.dumps(row),flush=True)
        del encoded,latent,pred,batch,topo,candidate,mapped
    shutil.copyfile(ROOT/'config.yaml',out/'config.yaml')
    print('CPU_COMPLETE',args.ids,'elapsed',time.monotonic()-start,flush=True)

if __name__=='__main__': main()
