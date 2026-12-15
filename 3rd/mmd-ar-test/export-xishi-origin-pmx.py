"""使用 Blender 4.3 后台只读导出 /mnt/mmd/blender/西施原皮.blend 为标准 PMX 2.0 + PNG 贴图。
不修改源 .blend 文件；合并 4 套 UE 骨架并映射为 MMD 标准骨骼名，支持 VMD 动作、WASM IK 与 MD 布料。
"""
import bpy
import struct
import math
import sys
import numpy as np
from pathlib import Path
from mathutils import Vector

# UE 骨骼名 → MMD 标准日文骨骼名映射表
UE_TO_MMD_BONE = {
    'root': '全ての親',
    'Root': '全ての親',
    'pelvis': '下半身',
    'spine_00': 'センター',
    'spine_01': '上半身',
    'spine_03': '上半身2',
    'neck_01': '首',
    'head': '頭',
    'clavicle_l': '左肩',
    'upperarm_l': '左腕',
    'lowerarm_l': '左ひじ',
    'hand_l': '左手首',
    'clavicle_r': '右肩',
    'upperarm_r': '右腕',
    'lowerarm_r': '右ひじ',
    'hand_r': '右手首',
    'thigh_l': '左足',
    'calf_l': '左ひざ',
    'foot_l': '左足首',
    'ball_l': '左つま先',
    'thigh_r': '右足',
    'calf_r': '右ひざ',
    'foot_r': '右足首',
    'ball_r': '右つま先',
    'thumb_01_l': '左親指０', 'thumb_02_l': '左親指１', 'thumb_03_l': '左親指２',
    'index_01_l': '左人指１', 'index_02_l': '左人指２', 'index_03_l': '左人指３',
    'middle_01_l': '左中指１', 'middle_02_l': '左中指２', 'middle_03_l': '左中指３',
    'ring_01_l': '左薬指１', 'ring_02_l': '左薬指２', 'ring_03_l': '左薬指３',
    'pinky_01_l': '左小指１', 'pinky_02_l': '左小指２', 'pinky_03_l': '左小指３',
    'thumb_01_r': '右親指０', 'thumb_02_r': '右親指１', 'thumb_03_r': '右親指２',
    'index_01_r': '右人指１', 'index_02_r': '右人指２', 'index_03_r': '右人指３',
    'middle_01_r': '右中指１', 'middle_02_r': '右中指２', 'middle_03_r': '右中指３',
    'ring_01_r': '右薬指１', 'ring_02_r': '右薬指２', 'ring_03_r': '右薬指３',
    'pinky_01_r': '右小指１', 'pinky_02_r': '右小指２', 'pinky_03_r': '右小指３',
}


def pack_text(s: str) -> bytes:
    raw = s.encode('utf-16-le')
    return struct.pack('<I', len(raw)) + raw


def find_linked_image(sock):
    """沿单个着色器输入接口向上游查找最近的 TEX_IMAGE 贴图"""
    if not sock or not sock.is_linked:
        return None
    visited = set()
    queue = [sock.links[0].from_node]
    while queue:
        node = queue.pop(0)
        if node in visited:
            continue
        visited.add(node)
        if node.type == 'TEX_IMAGE' and node.image and node.image.size[0] > 0:
            name_low = node.image.name.lower()
            if not any(tag in name_low for tag in ('_n.', '_normal', 'mask', 'arct', 'orsm', 'ao')):
                return node.image
        for inp in node.inputs:
            if inp.is_linked:
                queue.append(inp.links[0].from_node)
    return None


def is_procedural_mix_base_color(mat):
    """判断材质 Base Color 是否依赖多节点 MIX/COLORRAMP 合成（如西施眼球），需要 Cycles 烘焙"""
    if not mat or not mat.use_nodes:
        return False
    bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if not bsdf:
        return False
    bc = bsdf.inputs.get('Base Color')
    if not bc or not bc.is_linked:
        return False
    return bc.links[0].from_node.type in ('MIX', 'MIX_RGB', 'VALTORGB', 'GROUP')


def bake_material_base_color(obj, mat, tex_dir: Path, filename: str, size: int = 1024) -> str:
    """使用 Blender Cycles DIFFUSE(COLOR) 将程序化/多层混合材质烘焙为标准 PNG（不修改源 .blend）"""
    out_path = tex_dir / filename
    scene = bpy.context.scene
    prev_engine = scene.render.engine
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 4
    scene.cycles.use_denoising = False
    scene.render.bake.use_pass_direct = False
    scene.render.bake.use_pass_indirect = False
    scene.render.bake.use_pass_color = True
    scene.render.bake.margin = 4

    # 创建烘焙目标图像与临时 TEX_IMAGE 节点
    bake_img = bpy.data.images.new(name=f'_bake_{mat.name}', width=size, height=size, alpha=False)
    bake_img.colorspace_settings.name = 'sRGB'
    nt = mat.node_tree
    bake_node = nt.nodes.new('ShaderNodeTexImage')
    bake_node.image = bake_img
    prev_active = nt.nodes.active
    nt.nodes.active = bake_node

    # 选中目标网格并激活主 UVMap
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if obj.data.uv_layers:
        obj.data.uv_layers.active_index = 0

    try:
        bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, margin=4)
        # 追加 EMIT 烘焙（虹膜自发光），与漫反射颜色相加，还原 Blender 眼球的发光层
        emit_img = bpy.data.images.new(name=f'_bake_emit_{mat.name}', width=size, height=size, alpha=False)
        try:
            bake_node.image = emit_img
            bpy.ops.object.bake(type='EMIT', margin=4)
            n = size * size * 4
            c_buf = np.empty(n, dtype=np.float32)
            e_buf = np.empty(n, dtype=np.float32)
            bake_img.pixels.foreach_get(c_buf)
            emit_img.pixels.foreach_get(e_buf)
            merged = np.clip(c_buf + e_buf, 0.0, 1.0)
            merged[3::4] = 1.0
            bake_img.pixels.foreach_set(merged)
        finally:
            bake_node.image = bake_img
            bpy.data.images.remove(emit_img)
        bake_img.filepath_raw = str(out_path)
        bake_img.file_format = 'PNG'
        bake_img.save()
        print(f'[xishi-origin] baked procedural material "{mat.name}" -> textures/{filename}')
    finally:
        nt.nodes.remove(bake_node)
        nt.nodes.active = prev_active
        bpy.data.images.remove(bake_img)
        scene.render.engine = prev_engine

    return f'textures/{filename}'


def build_hair_albedo_alpha_png(alpha_img, base_linear_rgba, tex_dir: Path, filename: str) -> str:
    """针对 Base Color 未连贴图但 Alpha 连发丝贴图的头发材质，合成“深黑发色 + 发丝明暗 + 原始 Alpha”PNG"""
    out_path = tex_dir / filename
    w, h = alpha_img.size[0], alpha_img.size[1]
    buf = np.empty(w * h * 4, dtype=np.float32)
    alpha_img.pixels.foreach_get(buf)
    rgba = buf.reshape((h, w, 4))

    # 线性基色转 sRGB，并保证深黑发在 MMD Toon 光照下有自然层次而不死黑
    lin = np.array(base_linear_rgba[:3], dtype=np.float32)
    srgb = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(np.maximum(lin, 0.0), 1.0 / 2.4) - 0.055)
    base_rgb = np.maximum(srgb, np.array([0.13, 0.135, 0.165], dtype=np.float32))

    # 利用原 UE Hair S_M 贴图 R 通道做柔和发丝明暗调制，保留完整 Alpha 轮廓
    strand_shade = 0.78 + 0.34 * np.clip(rgba[:, :, 0], 0.0, 1.0)
    out = np.empty_like(rgba)
    out[:, :, 0] = np.clip(base_rgb[0] * strand_shade, 0.0, 1.0)
    out[:, :, 1] = np.clip(base_rgb[1] * strand_shade, 0.0, 1.0)
    out[:, :, 2] = np.clip(base_rgb[2] * strand_shade, 0.0, 1.0)
    # Blender 为 HASHED 随机透明：保留原始发丝 Alpha，由运行时 alphaTest=0.1 裁剪低 Alpha 噪点
    out[:, :, 3] = np.clip(rgba[:, :, 3], 0.0, 1.0)

    gen_img = bpy.data.images.new(name='_xishi_hair_gen', width=w, height=h, alpha=True)
    try:
        gen_img.pixels.foreach_set(out.ravel())
        gen_img.filepath_raw = str(out_path)
        gen_img.file_format = 'PNG'
        gen_img.save()
        print(f'[xishi-origin] synthesized hair texture -> textures/{filename} ({w}x{h})')
    finally:
        bpy.data.images.remove(gen_img)

    return f'textures/{filename}'


# 材质外观档案表：名称关键字 → PMX 高光参数与 sphere 贴图（查表，不用 if 链）
MATERIAL_PROFILES = (
    ('眼球', {'specular': (1.0, 1.0, 1.0), 'power': 120.0, 'sphere': 'xishi_eye_sphere.png', 'sphere_mode': 2}),
    ('hair_01', {'specular': (0.28, 0.28, 0.32), 'power': 40.0, 'sphere': None, 'sphere_mode': 0}),
)
DEFAULT_PROFILE = {'specular': (0.15, 0.15, 0.15), 'power': 5.0, 'sphere': None, 'sphere_mode': 0}


def profile_for(mat_name: str) -> dict:
    low = mat_name.lower()
    return next((p for key, p in MATERIAL_PROFILES if key in low), DEFAULT_PROFILE)


def build_eye_sphere_png(tex_dir: Path, filename: str, size: int = 256) -> str:
    """生成眼球加法 sphere 贴图：黑底 + 左上主高光 + 右下副高光（模拟 Blender 角膜窗口反光）"""
    ys, xs = np.mgrid[0:size, 0:size].astype(np.float32) / (size - 1)

    def blob(cx, cy, r, strength):
        d = np.sqrt((xs - cx) ** 2 + (ys - cy) ** 2)
        return strength * np.clip(1.0 - d / r, 0.0, 1.0) ** 1.5

    v = np.clip(blob(0.38, 0.32, 0.09, 1.0) + blob(0.62, 0.66, 0.04, 0.55), 0.0, 1.0)
    rgba = np.empty((size, size, 4), dtype=np.float32)
    rgba[:, :, 0] = v
    rgba[:, :, 1] = v
    rgba[:, :, 2] = v
    rgba[:, :, 3] = 1.0
    img = bpy.data.images.new(name='_xishi_eye_sphere', width=size, height=size, alpha=True)
    try:
        # Blender 像素原点在左下，需上下翻转后与 PMX（左上原点）一致
        img.pixels.foreach_set(np.flipud(rgba).ravel())
        img.filepath_raw = str(tex_dir / filename)
        img.file_format = 'PNG'
        img.save()
    finally:
        bpy.data.images.remove(img)
    return f'textures/{filename}'


def resolve_material_export(obj, mat, tex_dir: Path, exported_map: dict):
    """解析材质的 PMX 导出参数：{ rel_tex, diffuse, is_transparent, sort_group }"""
    if not mat or not mat.use_nodes:
        return None, (0.85, 0.85, 0.85, 1.0), False, 0

    mat_low = mat.name.lower()
    # 1. 眼线/泪膜（无贴图、位于眼球正前方）：设为极低透明水膜，避免灰白片挡住眼球
    if 'eyeline' in mat_low:
        return None, (0.95, 0.96, 1.0, 0.08), True, 2

    bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    bc_sock = bsdf.inputs.get('Base Color') if bsdf else None
    al_sock = bsdf.inputs.get('Alpha') if bsdf else None

    # 2. 复杂节点树合成材质（如眼球）：Cycles 烘焙完整 Color 贴图
    if is_procedural_mix_base_color(mat):
        cache_key = f'__baked__{mat.name}'
        if cache_key in exported_map:
            rel = exported_map[cache_key]
        else:
            safe = 'xishi_eye_baked.png' if '眼' in mat.name else f'baked_{mat.name}.png'
            rel = bake_material_base_color(obj, mat, tex_dir, safe, size=1024)
            exported_map[cache_key] = rel
        return rel, (1.0, 1.0, 1.0, 1.0), False, 0

    # 3. Base Color 未连线但 Alpha 连贴图（如头发 Hair_01）：合成纯黑发色 + 原始发丝 Alpha
    if bc_sock and not bc_sock.is_linked and al_sock and al_sock.is_linked:
        alpha_img = find_linked_image(al_sock)
        if alpha_img is not None:
            cache_key = f'__hair_synth__{mat.name}'
            if cache_key in exported_map:
                rel = exported_map[cache_key]
            else:
                rel = build_hair_albedo_alpha_png(
                    alpha_img, tuple(bc_sock.default_value), tex_dir, 'xishi_hair_albedo_alpha.png'
                )
                exported_map[cache_key] = rel
            return rel, (1.0, 1.0, 1.0, 1.0), True, 1

    # 4. 常规贴图材质：沿 Base Color 查找主贴图
    img = find_linked_image(bc_sock)
    if img is not None:
        rel = export_image_to_png(img, tex_dir, exported_map)
        is_alpha_mat = ('eyelash' in mat_low) or ('hair' in mat_low and 'prop' not in mat_low)
        return rel, (1.0, 1.0, 1.0, 1.0), is_alpha_mat, (2 if 'eyelash' in mat_low else (1 if is_alpha_mat else 0))

    return None, get_base_color_constant(mat), False, 0


def get_base_color_constant(mat):
    if not mat or not mat.use_nodes:
        return (0.85, 0.85, 0.85, 1.0)
    bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if not bsdf:
        return (0.85, 0.85, 0.85, 1.0)
    bc = bsdf.inputs.get('Base Color')
    alpha = bsdf.inputs.get('Alpha')
    a = float(alpha.default_value) if alpha and not alpha.is_linked else 1.0
    if bc and not bc.is_linked:
        c = bc.default_value
        return (float(c[0]), float(c[1]), float(c[2]), a)
    return (1.0, 1.0, 1.0, a)


def export_image_to_png(img, tex_dir: Path, exported_map: dict) -> str:
    if img.name in exported_map:
        return exported_map[img.name]
    safe = ''.join(ch if ch.isalnum() or ch in ('_', '-', '.') else '_' for ch in img.name)
    if not safe.lower().endswith('.png'):
        safe += '.png'
    out_path = tex_dir / safe
    # 使用临时拷贝保存为标准 PNG，不改动原 .blend
    img_copy = img.copy()
    try:
        img_copy.filepath_raw = str(out_path)
        img_copy.file_format = 'PNG'
        img_copy.save()
    finally:
        bpy.data.images.remove(img_copy)
    rel = f'textures/{safe}'
    exported_map[img.name] = rel
    return rel


def main():
    args = sys.argv[sys.argv.index('--') + 1:]
    out_pmx = Path(args[0]).resolve()
    out_pmx.parent.mkdir(parents=True, exist_ok=True)
    tex_dir = out_pmx.parent / 'textures'
    tex_dir.mkdir(parents=True, exist_ok=True)

    mesh_objs = [o for o in bpy.data.objects if o.type == 'MESH' and not o.hide_viewport]
    arm_objs = [o for o in bpy.data.objects if o.type == 'ARMATURE' and not o.hide_viewport]
    # 身体骨架排最前作为主干
    arm_objs.sort(key=lambda a: (0 if a.name == 'SK_0102503000001' else 1, a.name))

    # 1. 计算全体网格的 Z 范围与归一化缩放（目标 PMX 身高 16.5，脚底贴 Y=0）
    min_z = float('inf')
    max_z = float('-inf')
    for obj in mesh_objs:
        mw = obj.matrix_world
        for v in obj.data.vertices:
            wz = (mw @ v.co).z
            if wz < min_z:
                min_z = wz
            if wz > max_z:
                max_z = wz
    height = max(max_z - min_z, 1e-4)
    scale = 16.5 / height
    z_offset = min_z
    print(f'[xishi-origin] blender height={height:.4f}, min_z={min_z:.4f}, scale={scale:.4f}')

    def to_pmx_pos(v_world: Vector):
        # Blender Z-up 右手系 -> PMX Y-up 左手系（面向 -Z）
        return (v_world.x * scale, (v_world.z - z_offset) * scale, v_world.y * scale)

    def to_pmx_nrm(n_world: Vector):
        n = Vector((n_world.x, n_world.z, n_world.y))
        if n.length > 1e-8:
            n.normalize()
        else:
            n = Vector((0.0, 1.0, 0.0))
        return (n.x, n.y, n.z)

    # 2. 合并 4 套骨架为统一拓扑序骨骼表
    raw_bones = {}  # canonical_name -> { name, parent_canonical, pos_world }
    raw_order = []

    def canonical(bname: str) -> str:
        return UE_TO_MMD_BONE.get(bname, bname)

    for arm in arm_objs:
        mw = arm.matrix_world
        fallback_parent = '頭' if arm.name == 'SK_01025020002' else ('右手首' if '311001000' in arm.name else '全ての親')
        for bone in arm.data.bones:
            cname = canonical(bone.name)
            if cname in raw_bones:
                continue
            p_cname = canonical(bone.parent.name) if bone.parent else (None if cname == '全ての親' else fallback_parent)
            if p_cname == cname:
                p_cname = None
            raw_bones[cname] = {
                'name': cname,
                'en_name': bone.name,
                'parent': p_cname,
                'pos': to_pmx_pos(mw @ bone.head_local),
            }
            raw_order.append(cname)

    # 拓扑排序确保所有父骨索引 < 子骨索引
    bone_list = []
    bone_index_map = {}
    placed = set()
    remaining = list(raw_order)
    for _ in range(len(remaining) + 2):
        if not remaining:
            break
        next_rem = []
        progressed = False
        for cname in remaining:
            p = raw_bones[cname]['parent']
            if p is None or p not in raw_bones or p in placed:
                bone_index_map[cname] = len(bone_list)
                bone_list.append(raw_bones[cname])
                placed.add(cname)
                progressed = True
            else:
                next_rem.append(cname)
        if not progressed:
            # 兜底打破意外环
            for cname in next_rem:
                raw_bones[cname]['parent'] = '全ての親' if '全ての親' in placed else None
                bone_index_map[cname] = len(bone_list)
                bone_list.append(raw_bones[cname])
                placed.add(cname)
            break
        remaining = next_rem

    print(f'[xishi-origin] merged bones={len(bone_list)}')

    # 3. 预解析/烘焙复杂材质与合成头发贴图（在 to_mesh 之前执行，避免 Cycles bake 使临时 mesh 失效）
    exported_textures = {}  # img.name -> rel_path
    texture_list = []
    texture_index_map = {}

    def register_texture(rel_path: str) -> int:
        if rel_path not in texture_index_map:
            texture_index_map[rel_path] = len(texture_list)
            texture_list.append(rel_path)
        return texture_index_map[rel_path]

    resolved_mat_cache = {}
    for obj in mesh_objs:
        for mat in obj.data.materials:
            if mat and mat.name not in resolved_mat_cache:
                resolved_mat_cache[mat.name] = resolve_material_export(obj, mat, tex_dir, exported_textures)

    # 提取所有网格顶点、三角面与材质（按材质分组，确保 PMX 材质面数连续）
    depsgraph = bpy.context.evaluated_depsgraph_get()

    pmx_vertices = []
    material_buckets = []  # 收集材质桶，最后按 sort_group 排序确保不透明在前、透明在后

    for obj in mesh_objs:
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        mesh.calc_loop_triangles()
        mw = obj.matrix_world
        nrm_mat = mw.to_3x3().inverted().transposed()
        uv_layer = mesh.uv_layers.active.data if mesh.uv_layers.active else None

        # 映射对象顶点组到合并骨骼索引
        vg_to_bone = {}
        for vg in obj.vertex_groups:
            cname = canonical(vg.name)
            if cname in bone_index_map:
                vg_to_bone[vg.index] = bone_index_map[cname]

        # 按材质槽分组三角面
        mat_tris = {}
        for tri in mesh.loop_triangles:
            mat_tris.setdefault(tri.material_index, []).append(tri)

        for mat_idx, tris in sorted(mat_tris.items()):
            mat = obj.data.materials[mat_idx] if mat_idx < len(obj.data.materials) else None
            mat_name = mat.name if mat else f'{obj.name}_mat_{mat_idx}'
            if mat and mat.name in resolved_mat_cache:
                rel_tex, diffuse, _is_trans, sort_group = resolved_mat_cache[mat.name]
            else:
                rel_tex, diffuse, _is_trans, sort_group = (None, (0.85, 0.85, 0.85, 1.0), False, 0)
            tex_idx = register_texture(rel_tex) if rel_tex else -1

            local_vert_cache = {}
            bucket_faces = []
            for tri in tris:
                tri_vids = []
                for loop_idx in tri.loops:
                    loop = mesh.loops[loop_idx]
                    vi = loop.vertex_index
                    uv = (uv_layer[loop_idx].uv.x, 1.0 - uv_layer[loop_idx].uv.y) if uv_layer else (0.0, 0.0)
                    key = (vi, round(uv[0], 5), round(uv[1], 5))
                    pmx_vi = local_vert_cache.get(key)
                    if pmx_vi is None:
                        v = mesh.vertices[vi]
                        pos = to_pmx_pos(mw @ v.co)
                        nrm = to_pmx_nrm(nrm_mat @ loop.normal)
                        # 提取最多 4 个最大权重骨骼（BDEF4）
                        weights = []
                        for g in v.groups:
                            bi = vg_to_bone.get(g.group)
                            if bi is not None and g.weight > 1e-5:
                                weights.append((bi, g.weight))
                        weights.sort(key=lambda x: x[1], reverse=True)
                        weights = weights[:4]
                        total_w = sum(w for _, w in weights)
                        if total_w > 1e-6:
                            weights = [(bi, w / total_w) for bi, w in weights]
                        else:
                            weights = [(0, 1.0)]
                        while len(weights) < 4:
                            weights.append((0, 0.0))
                        pmx_vi = len(pmx_vertices)
                        pmx_vertices.append((pos, nrm, uv, weights))
                        local_vert_cache[key] = pmx_vi
                    tri_vids.append(pmx_vi)
                # 右手系转左手系反转三角面绕序，保证外法线朝外
                bucket_faces.append((tri_vids[0], tri_vids[2], tri_vids[1]))

            profile = profile_for(mat_name)
            sphere_idx = -1
            if profile['sphere']:
                sphere_rel = exported_textures.get('__sphere__' + profile['sphere'])
                if sphere_rel is None:
                    sphere_rel = build_eye_sphere_png(tex_dir, profile['sphere'])
                    exported_textures['__sphere__' + profile['sphere']] = sphere_rel
                sphere_idx = register_texture(sphere_rel)
            material_buckets.append({
                'profile': profile,
                'sphere_idx': sphere_idx,
                'name': mat_name,
                'diffuse': diffuse,
                'tex_idx': tex_idx,
                'faces': bucket_faces,
                'sort_group': sort_group,
            })

        eval_obj.to_mesh_clear()

    # 不透明材质排在前，头发/睫毛/泪膜等透明材质排在末尾，避免遮挡眼球与脸部
    material_buckets.sort(key=lambda b: b['sort_group'])
    pmx_faces = []
    pmx_materials = []
    for b in material_buckets:
        pmx_faces.extend(b['faces'])
        pmx_materials.append({
            'name': b['name'],
            'diffuse': b['diffuse'],
            'tex_idx': b['tex_idx'],
            'profile': b['profile'],
            'sphere_idx': b['sphere_idx'],
            'face_count': len(b['faces']),
        })

    print(f'[xishi-origin] verts={len(pmx_vertices)}, faces={len(pmx_faces)}, mats={len(pmx_materials)}, texs={len(texture_list)}')

    # 4. 写出标准 PMX 2.0 二进制文件（UTF-16LE，vertex_idx=4B，tex_idx=1B，mat_idx=1B，bone_idx=2B）
    buf = bytearray()
    buf += b'PMX '
    buf += struct.pack('<f', 2.0)
    # globals: [encoding=0(UTF16LE), extra_uv=0, v_idx=4, tex_idx=1, mat_idx=1, bone_idx=2, morph_idx=1, rigid_idx=1]
    buf += struct.pack('<B8B', 8, 0, 0, 4, 1, 1, 2, 1, 1)
    buf += pack_text('西施原皮')
    buf += pack_text('Xishi Origin')
    buf += pack_text('Exported from /mnt/mmd/blender/西施原皮.blend via Blender 4.3')
    buf += pack_text('Exported via Blender 4.3')

    # 顶点段
    buf += struct.pack('<I', len(pmx_vertices))
    for pos, nrm, uv, w in pmx_vertices:
        buf += struct.pack('<3f3f2fB', pos[0], pos[1], pos[2], nrm[0], nrm[1], nrm[2], uv[0], uv[1], 2)  # BDEF4
        buf += struct.pack('<4h4f', w[0][0], w[1][0], w[2][0], w[3][0], w[0][1], w[1][1], w[2][1], w[3][1])
        buf += struct.pack('<f', 1.0)  # edge scale

    # 面段
    buf += struct.pack('<I', len(pmx_faces) * 3)
    for f0, f1, f2 in pmx_faces:
        buf += struct.pack('<3I', f0, f1, f2)

    # 贴图段
    buf += struct.pack('<I', len(texture_list))
    for rel in texture_list:
        buf += pack_text(rel)

    # 材质段
    buf += struct.pack('<I', len(pmx_materials))
    for m in pmx_materials:
        d = m['diffuse']
        buf += pack_text(m['name'])
        buf += pack_text(m['name'])
        buf += struct.pack('<4f', d[0], d[1], d[2], d[3])       # diffuse
        sp = m['profile']['specular']
        buf += struct.pack('<3ff', sp[0], sp[1], sp[2], m['profile']['power'])  # specular + power
        buf += struct.pack('<3f', 0.52, 0.52, 0.52)             # ambient
        buf += struct.pack('<B', 0x01 | 0x02 | 0x04 | 0x08)     # 双面 + 地面影 + 自投影 + 接收影
        buf += struct.pack('<4ff', 0.0, 0.0, 0.0, 0.0, 0.0)     # edge
        buf += struct.pack('<bbBBb', m['tex_idx'], m['sphere_idx'], m['profile']['sphere_mode'], 1, 0) # tex, sphere, mode, shared_toon, toon_idx
        buf += pack_text('')
        buf += struct.pack('<I', m['face_count'] * 3)

    # 骨骼段
    buf += struct.pack('<I', len(bone_list))
    for b in bone_list:
        p_idx = bone_index_map.get(b['parent'], -1) if b['parent'] else -1
        buf += pack_text(b['name'])
        buf += pack_text(b['en_name'])
        buf += struct.pack('<3fhiH', b['pos'][0], b['pos'][1], b['pos'][2], p_idx, 0, 0x0002 | 0x0004 | 0x0008 | 0x0010)
        buf += struct.pack('<3f', 0.0, 0.2, 0.0)  # tail offset

    # 表情段 / 显示框架 / 刚体段 / 关节段（均为空）
    buf += struct.pack('<IIII', 0, 0, 0, 0)

    out_pmx.write_bytes(buf)
    print(f'[xishi-origin] wrote {out_pmx} ({len(buf)} bytes)')


if __name__ == '__main__':
    main()
