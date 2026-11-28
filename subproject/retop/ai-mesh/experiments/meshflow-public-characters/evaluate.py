"""独立评估角色重建与已有修复候选；不再调整模型或求解参数。"""
from pathlib import Path
from collections import defaultdict,Counter
import sys,json,hashlib
import numpy as np
import torch
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from mpl_toolkits.mplot3d.art3d import Poly3DCollection
ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT.parent.parent))
from meshcodec.meshflow_repair import audit_mesh
from meshcodec.meshvae_run import surface_metrics
torch.set_num_threads(2)

def read(path):
    lines=[line.split() for line in Path(path).read_text().splitlines()]
    v=np.asarray([[float(x) for x in p[1:4]] for p in lines if p and p[0]=='v'])
    f=np.asarray([[int(x.split('/')[0])-1 for x in p[1:4]] for p in lines if p and p[0]=='f'])
    return v,f

def face_set(faces): return {tuple(sorted(map(int,f))) for f in faces}

def bad_vertices(faces):
    links=defaultdict(list)
    for a,b,c in faces:
        links[a].append((b,c));links[b].append((c,a));links[c].append((a,b))
    invalid=[]
    for vertex,pairs in links.items():
        graph=defaultdict(set);degree=Counter()
        for a,b in pairs:
            graph[a].add(b);graph[b].add(a);degree[a]+=1;degree[b]+=1
        visited=set();stack=[next(iter(graph))]
        while stack:
            point=stack.pop()
            if point not in visited: visited.add(point);stack.extend(graph[point]-visited)
        if any(d!=2 for d in degree.values()) or len(visited)!=len(graph): invalid.append(int(vertex))
    return invalid

def draw(axis,geometry,title,bounds,elev=10,azim=-75,marks=None,color='#8bc5db'):
    axis.set_axis_off();axis.set_title(title,fontsize=9)
    if geometry is None:
        axis.text2D(.12,.5,'Unsupported open/nonmanifold input\nNo forced closing',transform=axis.transAxes)
        return
    v,f=geometry;v=v[:,[0,2,1]];center,radius=bounds
    axis.add_collection3d(Poly3DCollection(v[f],facecolor=color,edgecolor='#444',linewidth=.1))
    if marks: axis.scatter(*v[marks].T,color='red',s=18,depthshade=False)
    axis.set(xlim=(center[0]-radius,center[0]+radius),ylim=(center[1]-radius,center[1]+radius),zlim=(center[2]-radius,center[2]+radius))
    axis.set_box_aspect((1,1,1));axis.view_init(elev,azim)

def main():
    report=json.loads((ROOT/'result/report.json').read_text())
    repairs={r['id']:r for r in json.loads((ROOT/'repair/report.json').read_text())['samples']}
    selection={r['id']:r for r in json.loads((ROOT/'input-manifest.json').read_text())}
    summary=[]; figure=plt.figure(figsize=(13,18))
    views=[(0,-90,'Front'),(0,0,'Side'),(90,-90,'Top'),(0,90,'Back'),(25,-55,'Oblique')]
    for idx,row in enumerate(report['samples']):
        name=row['id'];folder=ROOT/'result'/name; mode=folder/row['mode']
        raw=read(folder/'source-original.obj');src=read(folder/'source-preprocessed-normalized.obj')
        baseline=read(mode/'reconstructed-normalized.obj');display_baseline=read(mode/'reconstructed-original-scale.obj')
        target=dict(vertices=torch.tensor(src[0],dtype=torch.float32),faces=torch.tensor(src[1],dtype=torch.long))
        expected=face_set(src[1]);actual=face_set(baseline[1]);reference_audit=audit_mesh(*src)
        evaluation=dict(id=name,selection_reason=selection[name]['selection_reason'],source=reference_audit,baseline=audit_mesh(*baseline),baseline_extra_faces=len(actual-expected),baseline_missing_faces=len(expected-actual),baseline_surface=surface_metrics(*baseline,target),encode_decode_seconds=row['encode_decode_seconds'],extract_seconds=row['extract_seconds'],peak_gpu_allocated_bytes=row['peak_gpu_allocated_bytes'])
        diagonal=float(np.linalg.norm(np.ptp(src[0],axis=0)))
        if len(src[0])==len(baseline[0]):
            distances=np.linalg.norm(src[0]-baseline[0],axis=-1)/diagonal
            evaluation['vertex_displacement_over_diagonal']=dict(mean=float(distances.mean()),p95=float(np.quantile(distances,.95)),maximum=float(distances.max()))
        candidate=None; marks=[]
        if name in repairs:
            repair=repairs[name];evaluation['repair']=repair
            status=repair['status'];stem='repaired' if status in {'repaired','unchanged'} else 'failed-candidate'
            candidate=read(ROOT/'repair'/name/row['mode']/(stem+'-original-scale.obj'))
            marks=bad_vertices(candidate[1]);evaluation['repair_invalid_vertex_indices']=marks
            label=f'{status}: {len(candidate[1])} faces\n{len(marks)} invalid vertex links (red)'
        else:
            evaluation['repair']=dict(status='unsupported-open-or-nonmanifold',reason='Reference has intentional/unknown openings; closed repair not applied')
            label='No structured candidate'
        center=(raw[0][:,[0,2,1]].min(0)+raw[0][:,[0,2,1]].max(0))/2;radius=np.ptp(raw[0],axis=0).max()*.55;bounds=(center,radius)
        meshes=[raw,display_baseline,candidate];labels=[f'{name}: source ({len(raw[1])} faces)',f'VAE ({len(baseline[1])} faces)',label]
        for col in range(3):
            draw(figure.add_subplot(5,3,idx*3+col+1,projection='3d'),meshes[col],labels[col],bounds,marks=marks if col==2 else None,color=['#8bc5db','#edb778','#93c891'][col])
        detail=plt.figure(figsize=(14,18))
        for vi,(elev,azim,view) in enumerate(views):
            for col in range(3):
                draw(detail.add_subplot(5,3,vi*3+col+1,projection='3d'),meshes[col],view+': '+labels[col],bounds,elev,azim,marks if col==2 else None,['#8bc5db','#edb778','#93c891'][col])
        detail.suptitle('Frozen MeshVAE | original source / raw extraction / structured extraction | Y-up shown upright')
        detail.tight_layout(rect=(0,0,1,.98));detail.savefig(ROOT/(name+'-five-views.png'),dpi=110);plt.close(detail)
        summary.append(evaluation)
        print(name,evaluation['repair']['status'],evaluation['baseline_surface'],flush=True)
    figure.suptitle('Public RigNet characters | Frozen reconstruction (not decimation)\nLeft: unmodified source | Middle: official extraction | Right: existing repair; failed candidates retained')
    figure.tight_layout(rect=(0,0,1,.97));figure.savefig(ROOT/'character-comparison.png',dpi=130);plt.close(figure)
    result=dict(training=False,dit_generation=False,reference_used_for_repair=False,global_surface_metrics_not_animation_test=True,pretrained_dataset_overlap_unknown=True,samples=summary)
    (ROOT/'evaluation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=='__main__': main()
