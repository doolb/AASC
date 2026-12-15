/**
 * PMX 材质外观档案：按材质名查表调整 Three.js 材质状态或升级为专用着色器，用于贴近 Blender 渲染。
 * 只修改本次加载出的材质实例；名称不匹配的材质（其他角色）不做任何处理。
 */
import { applyBlenderHairShader } from './display-pmx-hair-shader.mjs';

// 档案表：match 命中材质名后执行 apply（查表，不使用 if 链）
const PROFILES = Object.freeze([
    {
        // 西施原皮头发：升级为 Blender 专用头发着色器（Mipmap 覆盖率补偿 + HASHED 透明 + Kajiya-Kay 高光）
        match: /MI_\d+_Hair_01$/u,
        apply(material) {
            applyBlenderHairShader(material);
        }
    }
]);

/** 对单个材质应用匹配的外观档案，每个材质实例只执行一次。返回是否有档案被应用。 */
export function applyPmxMaterialProfile(material) {
    if (!material || material.userData?.pmxProfileApplied) return false;
    const profile = PROFILES.find((item) => item.match.test(String(material.name || '')));
    if (!profile) return false;
    profile.apply(material);
    material.userData = { ...material.userData, pmxProfileApplied: true };
    material.needsUpdate = true;
    return true;
}

export const PMX_MATERIAL_PROFILES = PROFILES;
