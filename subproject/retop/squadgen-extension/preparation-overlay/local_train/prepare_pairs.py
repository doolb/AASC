"""生成配准与四边标签审查候选，始终保留人工批准门禁。"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import time

import numpy as np
from scipy.spatial import cKDTree

from .audit_pairs import (Mesh, audit_mesh, load_obj, sha256, triangulate,
                          validate_pairs, write_json)


def peak_memory_bytes():
    """记录当前进程真实RSS峰值；不把子进程或显存混作本进程内存。"""
    if os.name != 'nt':
        import resource
        import sys
        return int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == 'darwin' else 1024))
    import ctypes
    from ctypes import wintypes
    class Counters(ctypes.Structure):
        _fields_ = [('cb', wintypes.DWORD), ('PageFaultCount', wintypes.DWORD)] + [
            (name, ctypes.c_size_t) for name in ('PeakWorkingSetSize', 'WorkingSetSize',
            'QuotaPeakPagedPoolUsage', 'QuotaPagedPoolUsage', 'QuotaPeakNonPagedPoolUsage',
            'QuotaNonPagedPoolUsage', 'PagefileUsage', 'PeakPagefileUsage')]
    counters = Counters()
    counters.cb = ctypes.sizeof(counters)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    psapi = ctypes.WinDLL('psapi', use_last_error=True)
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    if not psapi.GetProcessMemoryInfo(kernel.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
        raise OSError(ctypes.get_last_error(), 'GetProcessMemoryInfo failed')
    return int(counters.PeakWorkingSetSize)


def create_output(path):
    path = Path(path).resolve()
    path.mkdir(parents=True, exist_ok=False)
    return path


def transform_points(points, matrix):
    return np.asarray(points) @ matrix[:3, :3].T + matrix[:3, 3]


def register_pair(source, target, iterations=60, trim=0.9):
    """先以旋转不变的RMS半径统一缩放，再作截尾最近点刚体ICP。"""
    source, target = np.asarray(source), np.asarray(target)
    if iterations < 1 or not 0.5 <= trim <= 1:
        raise ValueError('iterations需为正数，trim范围为[0.5,1]')
    for points in (source, target):
        if points.ndim != 2 or points.shape[1] != 3 or len(points) < 4 or not np.isfinite(points).all():
            raise ValueError('配准需要至少4个有限三维点')
    centers = [points.mean(axis=0) for points in (source, target)]
    radii = [np.sqrt(np.mean(np.sum((points-center)**2, axis=1)))
             for points, center in zip((source, target), centers)]
    if min(radii) <= 1e-15:
        raise ValueError('零尺度点集')
    scale = radii[1] / radii[0]
    matrix = np.eye(4)
    matrix[:3, :3] *= scale
    matrix[:3, 3] = centers[1] - scale*centers[0]
    initial = matrix.copy()
    tree = cKDTree(target)
    history = []
    stop_reason = 'iteration_limit'
    for step in range(iterations):
        transformed = transform_points(source, matrix)
        distances, indices = tree.query(transformed, workers=2)
        chosen = np.argsort(distances)[:max(4, int(len(source)*trim))]
        left, right = transformed[chosen], target[indices[chosen]]
        lc, rc = left.mean(axis=0), right.mean(axis=0)
        u, _, vt = np.linalg.svd((left-lc).T @ (right-rc))
        rotation = vt.T @ u.T
        if np.linalg.det(rotation) < 0:
            vt[-1] *= -1
            rotation = vt.T @ u.T
        delta = np.eye(4)
        delta[:3, :3], delta[:3, 3] = rotation, rc-rotation@lc
        matrix = delta @ matrix
        updated_distances = tree.query(transform_points(source, matrix), workers=2)[0]
        updated_chosen = np.sort(updated_distances)[:len(chosen)]
        error = float(np.sqrt(np.mean(updated_chosen**2)))
        history.append(error)
        if len(history) > 3 and abs(history[-1]-history[-2]) < radii[1]*1e-8:
            stop_reason = 'sample_error_stable'
            break
    return matrix, dict(method='uniform RMS scale + trimmed rigid ICP', uniform_scale=float(scale),
                        initial_transform=initial.tolist(), transform=matrix.tolist(),
                        iterations=len(history), trimmed_sample_rms=history,
                        final_trimmed_sample_rms=history[-1], stop_reason=stop_reason,
                        orientation_and_layer_correspondence='not_verified',
                        note='local ICP; large rotations/symmetry can converge incorrectly; review required')


def as_surface(mesh):
    import trimesh
    return trimesh.Trimesh(vertices=mesh.vertices, faces=triangulate(mesh), process=False)


def sample_surface(surface, count, seed):
    """固定种子按三角面积取样，避免以顶点密度替代表面积权重。"""
    rng = np.random.default_rng(seed)
    areas = surface.area_faces
    if not np.isfinite(areas).all() or areas.sum() <= 0:
        raise ValueError('表面无有效面积')
    ids = rng.choice(len(areas), count, p=areas/areas.sum())
    uv = rng.random((count, 2))
    reflected = uv.sum(axis=1) > 1
    uv[reflected] = 1-uv[reflected]
    corners = surface.vertices[surface.faces[ids]]
    points = corners[:, 0] + uv[:, :1]*(corners[:, 1]-corners[:, 0]) + uv[:, 1:]*(corners[:, 2]-corners[:, 0])
    return points, surface.face_normals[ids]


def surface_metrics(points, target, diagonal, coverage_fraction=0.005):
    import trimesh
    if diagonal <= 0 or not np.isfinite(diagonal):
        raise ValueError('无效参考对角线')
    # 分块限制大高模最近三角查询的临时内存；实际距离仍落在三角表面而非采样点。
    distances = []
    for start in range(0, len(points), 128):
        _, distance, _ = trimesh.proximity.closest_point(target, points[start:start+128])
        distances.extend(distance)
    distance = np.asarray(distances)
    if not len(distance) or not np.isfinite(distance).all():
        raise ValueError('表面距离为空或出现非有限数')
    return dict(samples=len(distance), mean=float(distance.mean()),
                p95=float(np.quantile(distance, 0.95)), maximum_sampled=float(distance.max()),
                p95_fraction_diagonal=float(np.quantile(distance, 0.95)/diagonal),
                coverage=float(np.mean(distance <= diagonal*coverage_fraction)),
                coverage_tolerance_fraction=coverage_fraction,
                method='sampled points to triangle surface; not exact Hausdorff')


def assess_candidate(source, candidate, coverage):
    blockers = []
    if len(source['components']) != len(candidate['components']):
        blockers.append('component_count_changed')
    if not candidate['label_topology_eligible']:
        blockers.append('invalid_quad_topology')
    if any(coverage.get(direction, {}).get('coverage', 0) < 0.995
           for direction in ('low_to_candidate', 'candidate_to_low')):
        blockers.append('incomplete_surface_coverage')
    if not coverage.get('component_coverage', {}).get('complete', False):
        blockers.append('component_coverage_or_matching_failed')
    return dict(status='rejected' if blockers else 'needs_review', blockers=blockers,
                alignment_approved=False, label_approved=False, training_ready=False,
                self_intersections='not_checked', label_origin='LoopQuad-derived; not artist ground truth')


def component_coverage(source, candidate, diagonal, tolerance=0.005):
    """逐组件使用所有原顶点和面中心，确保小部件不会消失在全局随机采样中。"""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    import trimesh

    def labels(mesh):
        edges = np.array([(a, b) for f in mesh.faces for a, b in zip(f, f[1:]+f[:1])])
        graph = coo_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])),
                           shape=(len(mesh.vertices),)*2).tocsr()
        return connected_components(graph, directed=False)[1]

    def direction(left, right):
        left_labels, right_labels = labels(left), labels(right)
        target = as_surface(right)
        face_labels = right_labels[target.faces[:, 0]]
        result = []
        active_ids = sorted({int(left_labels[f[0]]) for f in left.faces})
        for component in active_ids:
            faces = [f for f in left.faces if left_labels[f[0]] == component]
            vertex_ids = np.unique(np.concatenate(faces))
            points = np.vstack([left.vertices[vertex_ids],
                                 np.array([left.vertices[f].mean(axis=0) for f in faces])])
            distances, hits = [], []
            for start in range(0, len(points), 128):
                _, d, indices = trimesh.proximity.closest_point(target, points[start:start+128])
                distances.extend(d); hits.extend(face_labels[indices])
            values, counts = np.unique(hits, return_counts=True)
            match = int(values[np.argmax(counts)])
            result.append(dict(component=component, matched_component=match,
                               match_fraction=float(counts.max()/len(hits)), probes=len(points),
                               coverage=float(np.mean(np.array(distances) <= diagonal*tolerance)),
                               maximum_fraction=float(np.max(distances)/diagonal)))
        return result

    forward, backward = direction(source, candidate), direction(candidate, source)
    backward_map = {r['component']: r['matched_component'] for r in backward}
    one_to_one = (len(forward) == len(backward) and
                  len({r['matched_component'] for r in forward}) == len(forward) and
                  all(backward_map.get(r['matched_component']) == r['component'] for r in forward))
    complete = one_to_one and all(r['coverage'] == 1 and r['match_fraction'] >= 0.995 for r in forward+backward)
    return dict(complete=bool(complete), one_to_one=one_to_one,
                low_to_candidate=forward, candidate_to_low=backward,
                tolerance_fraction_diagonal=tolerance,
                note='vertices and face-centers per component; geometric match, not semantic proof')


def read_candidate(path):
    """工具退出0仍可能没有合法网格；拒绝候选但保留已配准低模的审查流程。"""
    try:
        mesh = load_obj(path)
        report = audit_mesh(mesh)
        triangulate(mesh)
        return mesh, report
    except (ValueError, OSError) as exc:
        return None, dict(status='rejected', blockers=['invalid_candidate_geometry'],
                          candidate_error=f'{type(exc).__name__}: {exc}')


def deduplicate_faces(mesh):
    """显式副本诊断：仅删除完全相同的索引环，不焊点、不合并邻面、不改变坐标。"""
    seen, faces, removed = set(), [], []
    for index, face in enumerate(mesh.faces):
        reverse = list(reversed(face))
        key = min([tuple(face[i:]+face[:i]) for i in range(len(face))] +
                  [tuple(reverse[i:]+reverse[:i]) for i in range(len(face))])
        if key in seen:
            removed.append(index)
            continue
        seen.add(key)
        faces.append(list(face))
    return Mesh(mesh.vertices.copy(), faces), dict(removed_face_indices=removed,
        source_faces=len(mesh.faces), result_faces=len(faces),
        policy='exact index cycles including reversed winding; retain first; no vertex welding')


def write_obj(path, mesh):
    with Path(path).open('x', encoding='utf-8', newline='\n') as stream:
        stream.write('# SQuadGen derived review candidate; original source unchanged\n')
        for point in mesh.vertices:
            stream.write('v ' + ' '.join(format(float(v), '.17g') for v in point) + '\n')
        for face in mesh.faces:
            stream.write('f ' + ' '.join(str(v+1) for v in face) + '\n')


def render_review(output, high_surface, meshes, seed):
    """同尺度五视图和自包含旋转审查页；高模采用表面积点样本显示并明确标注。"""
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.collections import LineCollection
    points, normals = sample_surface(high_surface, 50000, seed)
    center = high_surface.bounds.mean(axis=0)
    radius = np.max(high_surface.extents)*0.58
    cameras = [('front', [0, 0, 1]), ('back', [0, 0, -1]), ('side', [1, 0, 0]),
               ('top', [0, 1, 0]), ('oblique', [1, 0.6, 1])]
    edge_sets = []
    for _, mesh in meshes:
        edges = set()
        for face in mesh.faces:
            edges.update(tuple(sorted((a, b))) for a, b in zip(face, face[1:]+face[:1]))
        edge_sets.append(mesh.vertices[np.array(sorted(edges))])
    figure, axes = plt.subplots(5, len(meshes)+1, figsize=(5*(len(meshes)+1), 20))
    for row, (view, direction) in enumerate(cameras):
        z = np.asarray(direction, dtype=float); z /= np.linalg.norm(z)
        up = np.array([0., 1., 0.]) if abs(z[1]) < 0.95 else np.array([0., 0., -1.])
        x = np.cross(up, z); x /= np.linalg.norm(x)
        y = np.cross(z, x)
        basis = np.stack([x, y, z], axis=1)
        projected = (points-center) @ basis
        order = np.argsort(projected[:, 2])
        shade = 0.35 + 0.5*np.abs(normals @ z)
        for col in range(len(meshes)+1):
            ax = axes[row, col]
            ax.set_facecolor('#f1f3f5')
            if col == 0:
                ax.scatter(projected[order, 0], projected[order, 1], c=shade[order], cmap='gray',
                           vmin=0, vmax=1, s=0.7, linewidths=0, rasterized=True)
            else:
                lines = (edge_sets[col-1]-center) @ basis
                ax.add_collection(LineCollection(lines[:, :, :2], colors='#126782', linewidths=0.25))
            ax.set(xlim=(-radius, radius), ylim=(-radius, radius), aspect='equal')
            ax.set_title(view + ' / ' + (['high surface samples']+[name for name, _ in meshes])[col])
            ax.axis('off')
    figure.suptitle('Shared coordinates and scale | candidate review only | hidden edges visible in wireframes')
    figure.tight_layout(rect=(0, 0, 1, 0.98))
    figure.savefig(output/'five-views.png', dpi=130)
    plt.close(figure)
    payload = dict(points=((points[::2]-center)/radius).round(5).tolist(),
                   meshes=[dict(name=name, edges=((edges-center)/radius).round(5).tolist())
                           for (name, _), edges in zip(meshes, edge_sets)])
    page = '''<!doctype html><meta charset="utf-8"><title>高低模配准审查</title>
<style>body{margin:0;background:#edf1f4;font:15px system-ui;color:#173248}header{padding:16px}canvas{width:100%;height:75vh;touch-action:none}button{margin-right:8px;padding:8px}small{display:block;margin-top:8px}</style>
<header><b>高低模配准与标签候选审查</b><p>拖动同步旋转，滚轮缩放。高模显示表面积采样点；线框显示全部边，不能据此判断自交。</p>
<button id="front">正视</button><button id="side">侧视</button><button id="top">顶视</button><button id="overlay">切换高模叠加</button>
<small>所有面板共用坐标和比例。候选尚未获准训练，数值与拒绝原因见 report.json。</small></header><canvas></canvas>
<script>const data=PAYLOAD;const c=document.querySelector('canvas'),g=c.getContext('2d');let yaw=0,pitch=0,zoom=1,drag=null,overlay=false;
function project(v){const x=v[0]*Math.cos(yaw)+v[2]*Math.sin(yaw),z=-v[0]*Math.sin(yaw)+v[2]*Math.cos(yaw);return [x,v[1]*Math.cos(pitch)-z*Math.sin(pitch),v[1]*Math.sin(pitch)+z*Math.cos(pitch)]}
function draw(){c.width=c.clientWidth*devicePixelRatio;c.height=c.clientHeight*devicePixelRatio;const n=1+data.meshes.length,w=c.width/n,h=c.height,s=Math.min(w,h)*.43*zoom;g.fillStyle='#edf1f4';g.fillRect(0,0,c.width,c.height);const pts=data.points.map(project).sort((a,b)=>a[2]-b[2]);
for(let i=0;i<n;i++){g.save();g.beginPath();g.rect(i*w,0,w,h);g.clip();g.fillStyle='#173248';g.font=(16*devicePixelRatio)+'px system-ui';g.fillText(i===0?'原高模（采样显示）':data.meshes[i-1].name,i*w+15*devicePixelRatio,28*devicePixelRatio);const ox=w*(i+.5),oy=h*.5;
if(i===0||overlay){g.fillStyle=i===0?'#7d8b96':'#bdc6cc';for(const p of pts)g.fillRect(ox+p[0]*s,oy-p[1]*s,devicePixelRatio,devicePixelRatio)}
if(i>0){g.strokeStyle=i===1?'#087b9c':'#a24728';g.lineWidth=devicePixelRatio*.6;g.beginPath();for(const e of data.meshes[i-1].edges){const a=project(e[0]),b=project(e[1]);g.moveTo(ox+a[0]*s,oy-a[1]*s);g.lineTo(ox+b[0]*s,oy-b[1]*s)}g.stroke()}g.restore();}}
c.onpointerdown=e=>{drag=[e.clientX,e.clientY];c.setPointerCapture(e.pointerId)};c.onpointerup=()=>drag=null;c.onpointercancel=()=>drag=null;
c.onpointermove=e=>{if(!drag)return;yaw+=(e.clientX-drag[0])*.008;pitch+=(e.clientY-drag[1])*.008;drag=[e.clientX,e.clientY];draw()};c.onwheel=e=>{e.preventDefault();zoom=Math.max(.3,Math.min(8,zoom*Math.exp(-e.deltaY*.001)));draw()};
document.querySelector('#front').onclick=()=>{yaw=0;pitch=0;draw()};document.querySelector('#side').onclick=()=>{yaw=Math.PI/2;pitch=0;draw()};document.querySelector('#top').onclick=()=>{yaw=0;pitch=Math.PI/2;draw()};document.querySelector('#overlay').onclick=()=>{overlay=!overlay;draw()};window.onresize=draw;draw();</script>'''
    (output/'review.html').write_text(page.replace('PAYLOAD', json.dumps(payload).replace('<', '\\u003c')), encoding='utf-8')


def prepare(high_path, low_path, output, asset_id='asset', seed=0, samples=5000, loopquad=None,
            deduplicate=False):
    if samples < 100:
        raise ValueError('至少100个距离样本')
    record = validate_pairs([dict(asset_id=asset_id, split='train', high=str(high_path), low=str(low_path))], Path.cwd())[0]
    output = create_output(output)
    report = dict(format_version=1, status='running', source=record, training_ready=False,
                  alignment_approved=False, label_approved=False, seed=seed, samples=samples)
    start = time.perf_counter()
    try:
        high, low = load_obj(record['high']), load_obj(record['low'])
        report['high_audit'], report['low_audit'] = audit_mesh(high), audit_mesh(low)
        write_json(output/'report.json', report)
        high_surface, low_surface = as_surface(high), as_surface(low)
        high_points, _ = sample_surface(high_surface, 30000, seed)
        low_points, _ = sample_surface(low_surface, 16000, seed+1)
        matrix, report['registration'] = register_pair(low_points, high_points)
        aligned = Mesh(transform_points(low.vertices, matrix), low.faces)
        write_obj(output/'low_aligned.obj', aligned)
        aligned_surface = as_surface(aligned)
        high_samples, _ = sample_surface(high_surface, samples, seed+2)
        low_samples, _ = sample_surface(aligned_surface, samples, seed+3)
        diagonal = float(np.linalg.norm(high_surface.extents))
        report['alignment_metrics'] = dict(high_to_low=surface_metrics(high_samples, aligned_surface, diagonal),
                                            low_to_high=surface_metrics(low_samples, high_surface, diagonal))
        report['status'] = 'needs_review'
        meshes = [('aligned low', aligned)]
        write_json(output/'report.json', report)
        if loopquad:
            candidate_path = output/'low_quad_candidate.obj'
            tool_input = output/'low_aligned.obj'
            if deduplicate:
                cleaned, report['duplicate_cleanup'] = deduplicate_faces(aligned)
                report['duplicate_cleanup']['audit'] = audit_mesh(cleaned)
                tool_input = output/'low_deduplicated.obj'
                write_obj(tool_input, cleaned)
            command = [str(Path(loopquad).resolve()), '-i', str(tool_input),
                       '-o', str(candidate_path), '-q', '0', '-m', '0', '--subdiv=false']
            with (output/'loopquad.log').open('w', encoding='utf-8') as log:
                result = subprocess.run(command, stdout=log, stderr=subprocess.STDOUT, timeout=300)
            report['loopquad'] = dict(command=command, exit_code=result.returncode,
                                      executable_sha256=sha256(loopquad), quality_threshold=0,
                                      note='q=0 keeps maximum diagnostic candidates; not quality acceptance')
            if result.returncode != 0 or not candidate_path.is_file():
                report.update(status='rejected', blockers=['loopquad_failed_or_empty'])
            else:
                candidate, candidate_audit = read_candidate(candidate_path)
                if candidate is None:
                    report.update(candidate_audit)
                else:
                    report['candidate_audit'] = candidate_audit
                    candidate_surface = as_surface(candidate)
                    candidate_samples, _ = sample_surface(candidate_surface, samples, seed+4)
                    coverage = dict(low_to_candidate=surface_metrics(low_samples, candidate_surface, diagonal),
                                    candidate_to_low=surface_metrics(candidate_samples, aligned_surface, diagonal),
                                    component_coverage=component_coverage(aligned, candidate, diagonal))
                    report['candidate_coverage'] = coverage
                    report['candidate_to_high'] = surface_metrics(candidate_samples, high_surface, diagonal)
                    report.update(assess_candidate(report['low_audit'], candidate_audit, coverage))
                    meshes.append(('quad candidate', candidate))
        write_json(output/'report.json', report)
        render_review(output, high_surface, meshes, seed+5)
        for role in ('high', 'low'):
            if sha256(record[role]) != record[role+'_sha256']:
                raise RuntimeError('准备期间源文件改变')
        report['sources_unchanged'] = True
        report['elapsed_seconds'] = time.perf_counter()-start
        report['peak_process_working_set_bytes'] = peak_memory_bytes()
        report['implementation_sha256'] = {name: sha256(Path(__file__).parent/name)
                                           for name in ('audit_pairs.py', 'prepare_pairs.py')}
        report['outputs'] = {p.name: sha256(p) for p in output.iterdir() if p.is_file() and p.name != 'report.json'}
        write_json(output/'report.json', report)
        return report
    except Exception as exc:
        report.update(status='failed', error=f'{type(exc).__name__}: {exc}',
                      elapsed_seconds=time.perf_counter()-start)
        write_json(output/'report.json', report)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--high', type=Path, required=True)
    parser.add_argument('--low', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--asset-id', default='asset')
    parser.add_argument('--loopquad', type=Path)
    parser.add_argument('--samples', type=int, default=5000)
    parser.add_argument('--seed', type=int, default=0)
    parser.add_argument('--deduplicate-faces', action='store_true', help='仅在LoopQuad输入副本去除完全重复索引面并记录')
    args = parser.parse_args()
    try:
        report = prepare(args.high, args.low, args.output, args.asset_id,
                         args.seed, args.samples, args.loopquad, args.deduplicate_faces)
        print(json.dumps(dict(status=report['status'], training_ready=False, output=str(args.output))))
    except Exception as exc:
        parser.exit(1, f'准备失败: {exc}\n')


if __name__ == '__main__':
    main()
