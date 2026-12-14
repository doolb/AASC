"""将已复核的数值网格与弱描述转为独立生成清单，原模型不改写。"""

import argparse
import json
from pathlib import Path

from meshcodec.mesh import canonicalize, read_mesh
from meshcodec.official_meshvae_adapter import object_id, sha256


def prepare(source_root, annotations, output):
    root, output = Path(source_root), Path(output)
    if output.exists():
        raise FileExistsError(f"拒绝覆盖数据准备目录：{output}")
    records = [json.loads(line) for line in Path(annotations).read_text(encoding="utf-8").splitlines() if line.strip()]
    rows, rejected, assets, hashes = [], [], set(), {}
    output.mkdir(parents=True)
    (output / "meshes").mkdir()
    for row in records:
        uid = row["asset_id"]
        if uid in assets or not uid.isalnum():
            raise ValueError("资产ID重复或不安全")
        assets.add(uid)
        if row['split'] not in {'train', 'val', 'test'}:
            raise ValueError("数据划分无效")
        source = (root / row["source"]).resolve()
        if not source.is_relative_to(root.resolve()) or sha256(source) != row["mesh_sha256"]:
            raise ValueError("源模型路径/SHA与标注不匹配")
        previous = hashes.setdefault(row['mesh_sha256'], row['split'])
        if previous != row['split']:
            raise ValueError("同一源内容跨划分")
        if not row['review']['shape_caption_candidate']:
            rejected.append({'asset_id': uid, 'reason': 'annotation_not_shape_caption_candidate'})
            continue
        annotation = row['annotation']
        if annotation['label_source']['kind'] != 'ai_visual_review' or annotation['human_verified']:
            raise ValueError("本入口只接受显式AI弱标注，不伪造人工状态")
        try:
            mesh, _, _ = canonicalize(read_mesh(source))
        except ValueError as error:
            rejected.append({'asset_id': uid, 'reason': str(error)})
            continue
        destination = output / 'meshes' / (uid + '.obj')
        lines = ['# Canonical vertex order; original source is unchanged.']
        lines.extend('v ' + ' '.join(format(float(v), '.17g') for v in xyz) for xyz in mesh.vertices)
        lines.extend('f ' + ' '.join(str(int(i) + 1) for i in tri) for tri in mesh.faces)
        destination.write_text('\n'.join(lines) + '\n', encoding='utf-8')
        rows.append({'asset_id': uid, 'split': row['split'], 'mesh': 'meshes/' + destination.name,
                     'mesh_sha256': sha256(destination), 'original_sha256': row['mesh_sha256'],
                     'original_source': row['source'], 'prompt': annotation['geometry_description'],
                     'label_source': annotation['label_source'], 'original_metadata': row['original_metadata'],
                     'annotation_sha256': object_id(row)})
    result = {'format': 'qwen-geometry-sources-v1', 'annotations_sha256': sha256(annotations),
              'rows': rows, 'rejected': rejected}
    (output / 'sources.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return {'accepted': len(rows), 'rejected': len(rejected), 'output': str(output)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ('source-root', 'annotations', 'output'):
        parser.add_argument('--' + key, required=True)
    args = parser.parse_args()
    print(json.dumps(prepare(args.source_root, args.annotations, args.output), ensure_ascii=False))
