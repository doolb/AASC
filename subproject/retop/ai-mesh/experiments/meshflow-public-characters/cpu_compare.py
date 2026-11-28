"""比较CPU FP32与GPU FP16实际产物，保留精度/平台差异。"""
from pathlib import Path
import json,numpy as np
from evaluate import read,face_set,draw,bad_vertices,plt
ROOT=Path(__file__).resolve().parent
cpu=json.loads((ROOT/'cpu-result/report.json').read_text())['samples'][0]
repair=json.loads((ROOT/'cpu-repair/report.json').read_text())['samples'][0]
folder=ROOT/'cpu-result/8333_ori';mode=folder/'fp32-mean'
src=read(folder/'source-original.obj');cv=read(mode/'reconstructed-original-scale.obj')
gpu=read(ROOT/'result/8333_ori/fp16-mean/reconstructed-original-scale.obj')
stem='repaired' if repair['status'] in {'repaired','unchanged'} else 'failed-candidate'
candidate=read(ROOT/'cpu-repair/8333_ori/fp32-mean'/(stem+'-original-scale.obj'))
marks=bad_vertices(candidate[1]);delta=np.linalg.norm(cv[0]-gpu[0],axis=-1)/np.linalg.norm(np.ptp(src[0],axis=0))
report=dict(cpu=cpu,repair=repair,comparison_to_gpu_fp16=dict(same_vertex_count=len(cv[0])==len(gpu[0]),same_face_set=face_set(cv[1])==face_set(gpu[1]),cpu_only_faces=len(face_set(cv[1])-face_set(gpu[1])),gpu_only_faces=len(face_set(gpu[1])-face_set(cv[1])),vertex_delta_mean_over_source_diagonal=float(delta.mean()),vertex_delta_max_over_source_diagonal=float(delta.max())),note='Precision, PyTorch version and backend all differ; not an isolated device-only comparison.')
(ROOT/'cpu-comparison.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
figure=plt.figure(figsize=(16,18))
center=(src[0][:,[0,2,1]].min(0)+src[0][:,[0,2,1]].max(0))/2;radius=np.ptp(src[0],axis=0).max()*.55
meshes=[src,gpu,cv,candidate];labels=['Source','GPU FP16','CPU FP32',f'CPU repair: {repair["status"]}']
for row,(elev,azim,view) in enumerate([(0,-90,'Front'),(0,0,'Side'),(90,-90,'Top'),(0,90,'Back'),(25,-55,'Oblique')]):
    for col in range(4):
        draw(figure.add_subplot(5,4,row*4+col+1,projection='3d'),meshes[col],f'{view}: {labels[col]}\n{len(meshes[col][1])} faces',(center,radius),elev,azim,marks if col==3 else None,['#8bc5db','#edb778','#d5b0df','#93c891'][col])
figure.suptitle('Same human character | CPU test completed | Red: invalid vertex neighborhoods')
figure.tight_layout(rect=(0,0,1,.98));figure.savefig(ROOT/'cpu-comparison.png',dpi=110);plt.close(figure)
print(json.dumps(dict(status=repair['status'],comparison=report['comparison_to_gpu_fp16'])))
