/**
 * Blender 头发专用着色器：还原 Blender Principled BSDF + HASHED 随机透明 + Kajiya-Kay 各向异性发丝高光。
 * 保留 Three.js SkinnedMesh 蒙皮、Morph、阴影接收/投射以及灯光面板全部 uniform 接口，
 * 仅作用于命中的头发材质实例，不影响其他材质或角色。
 */
import { Color, DoubleSide, ShaderLib, Vector2, Vector3 } from 'three';

const BLENDER_HAIR_VERTEX_SHADER = ShaderLib.phong.vertexShader
    .replace('#include <envmap_pars_vertex>', '')
    .replace('#include <envmap_vertex>', '');

const BLENDER_HAIR_FRAGMENT_SHADER = /* glsl */`
#define BLENDER_HAIR

uniform vec3 diffuse;
uniform vec3 emissive;
uniform vec3 specular;
uniform float shininess;
uniform float opacity;
uniform float pmxStandardLighting;
uniform float pmxFillUsesKeyShadow;
uniform vec2 pmxFillKeyFacingRange;
uniform vec3 pmxRimColor1;
uniform vec3 pmxRimColor2;
uniform float pmxRimIntensity1;
uniform float pmxRimIntensity2;
uniform vec3 pmxRimDirection1;
uniform vec3 pmxRimDirection2;
uniform float testSpecularEnabled;
uniform vec3 testSpecularColor;
uniform float testSpecularIntensity;
uniform float testSpecularShininess;

varying vec3 vViewPosition;

#include <common>
#include <packing>
#include <dithering_pars_fragment>
#include <color_pars_fragment>
#include <uv_pars_fragment>
#include <map_pars_fragment>
#include <alphatest_pars_fragment>
#include <aomap_pars_fragment>
#include <fog_pars_fragment>
#include <bsdfs>
#include <lights_pars_begin>
#include <normal_pars_fragment>
#include <shadowmap_pars_fragment>
#include <clipping_planes_pars_fragment>

struct BlenderHairMaterial {
    vec3 diffuseColor;
    vec3 hairTangent;
    float strandShift;
};

// Blender EEVEE HASHED 同款屏幕空间蓝噪哈希（Interleaved Gradient Noise）
float hairIgnHash( vec2 p ) {
    return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) );
}

// Kajiya-Kay 沿发丝切线的各向异性高光项
float hairStrandSpecular( vec3 tangent, vec3 viewDir, vec3 lightDir, float exponent ) {
    vec3 halfDir = normalize( lightDir + viewDir );
    float dotTH = dot( tangent, halfDir );
    float sinTH = sqrt( max( 0.0, 1.0 - dotTH * dotTH ) );
    float dirAtten = smoothstep( -1.0, 0.0, dotTH );
    return dirAtten * pow( sinTH, exponent );
}

void RE_Direct_BlenderHair(
    const in IncidentLight directLight,
    const in vec3 geometryPosition,
    const in vec3 geometryNormal,
    const in vec3 geometryViewDir,
    const in vec3 geometryClearcoatNormal,
    const in BlenderHairMaterial material,
    inout ReflectedLight reflectedLight
) {
    float dotNL = dot( geometryNormal, directLight.direction );
    // 柔和包裹漫反射并乘 RECIPROCAL_PI（与 BRDF_Lambert / Blender Principled 能量守恒一致）
    float wrapDiffuse = clamp( ( dotNL + 0.35 ) / 1.35, 0.0, 1.0 );
    float lambert = max( dotNL, 0.0 );
    float diffuseTerm = mix( wrapDiffuse, lambert, 0.35 );
    reflectedLight.directDiffuse += directLight.color * diffuseTerm * material.diffuseColor * RECIPROCAL_PI;

    // 双层 Kajiya-Kay 各向异性高光：贴近 Blender Roughness=0.5 黑发的柔和丝绸光带
    vec3 t1 = normalize( material.hairTangent + geometryNormal * ( material.strandShift - 0.10 ) );
    vec3 t2 = normalize( material.hairTangent + geometryNormal * ( material.strandShift + 0.14 ) );
    float lightFacing = smoothstep( -0.2, 0.35, dotNL );
    float spec1 = hairStrandSpecular( t1, geometryViewDir, directLight.direction, 88.0 ) * 0.055;
    float spec2 = hairStrandSpecular( t2, geometryViewDir, directLight.direction, 26.0 ) * 0.028;
    vec3 specTint = mix( vec3( 1.0 ), vec3( 0.72, 0.75, 0.84 ), 0.35 );
    reflectedLight.directSpecular += directLight.color * lightFacing * ( vec3( spec1 ) + specTint * spec2 );

    if ( testSpecularEnabled > 0.5 ) {
        float panelSpec = hairStrandSpecular( t1, geometryViewDir, directLight.direction, max( testSpecularShininess, 8.0 ) );
        reflectedLight.directSpecular += directLight.color * lightFacing * testSpecularColor * panelSpec * testSpecularIntensity * 0.12;
    }
}

void RE_IndirectDiffuse_BlenderHair(
    const in vec3 irradiance,
    const in vec3 geometryPosition,
    const in vec3 geometryNormal,
    const in vec3 geometryViewDir,
    const in vec3 geometryClearcoatNormal,
    const in BlenderHairMaterial material,
    inout ReflectedLight reflectedLight
) {
    reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( material.diffuseColor ) * 0.72;
}

#define RE_Direct RE_Direct_BlenderHair
#define RE_IndirectDiffuse RE_IndirectDiffuse_BlenderHair

void main() {
    #include <clipping_planes_fragment>

    vec4 diffuseColor = vec4( diffuse, opacity );
    float rawAlpha = 1.0;
    float strandLuma = 0.025;

    #ifdef USE_MAP
        vec4 sampledDiffuseColor = texture2D( map, vMapUv );
        // Mipmap 覆盖率补偿：防止 2048 细发丝在远距或掠射角被箱式平均稀释成镂空
        vec2 uvFootprint = fwidth( vMapUv ) * 2048.0;
        float mipEst = max( 0.0, log2( max( max( uvFootprint.x, uvFootprint.y ), 1.0 ) ) );
        float coverage = clamp( sampledDiffuseColor.a * ( 1.0 + mipEst * 0.55 ), 0.0, 1.0 );
        rawAlpha = coverage;

        // Blender EEVEE HASHED 透明：实心区直接写深度，半透明发梢走 IGN 蓝噪顺序无关过渡
        if ( rawAlpha <= 0.02 ) discard;
        if ( rawAlpha < 0.45 ) {
            float softAlpha = ( rawAlpha - 0.02 ) / 0.43;
            if ( softAlpha < hairIgnHash( gl_FragCoord.xy ) ) discard;
        }

        // 还原 Blender Principled 深黑发色并保留发丝明暗纹理层次
        vec3 baseHair = max( sampledDiffuseColor.rgb, vec3( 0.012, 0.013, 0.016 ) );
        diffuseColor.rgb = baseHair;
        strandLuma = sampledDiffuseColor.r;
    #endif

    diffuseColor.a = 1.0;

    ReflectedLight reflectedLight = ReflectedLight( vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ), vec3( 0.0 ) );

    #include <normal_fragment_begin>

    // 从 vMapUv.y 的屏幕空间导数实时构造沿发丝走向的切线，用于 Kajiya-Kay 高光
    vec3 hairTangent = normalize( cross( normal, vec3( 1.0, 0.0, 0.0 ) ) + vec3( 0.0, 0.001, 0.0 ) );
    #ifdef USE_MAP
        vec3 dp1 = dFdx( -vViewPosition );
        vec3 dp2 = dFdy( -vViewPosition );
        vec2 duv1 = dFdx( vMapUv );
        vec2 duv2 = dFdy( vMapUv );
        vec3 bitangent = dp2 * duv1.x - dp1 * duv2.x;
        if ( dot( bitangent, bitangent ) > 1e-10 ) {
            hairTangent = normalize( bitangent );
        }
    #endif
    hairTangent = normalize( hairTangent - normal * dot( hairTangent, normal ) );

    BlenderHairMaterial material;
    material.diffuseColor = diffuseColor.rgb;
    material.hairTangent = hairTangent;
    material.strandShift = clamp( ( strandLuma - 0.024 ) * 6.0, -0.18, 0.18 );

    #include <lights_fragment_begin>
    #include <lights_fragment_end>
    #include <aomap_fragment>

    vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + reflectedLight.directSpecular + emissive;

    // 边缘光按黑发菲涅尔反射率柔和衰减，避免在黑发上形成过曝亮蓝/亮粉色块
    float pmxRimViewDot = max( dot( normal, normalize( vViewPosition ) ), 0.0 );
    float pmxRimEdge = smoothstep( 0.42, 0.88, 1.0 - pmxRimViewDot );
    vec3 pmxRimViewDir1 = normalize( mat3( viewMatrix ) * pmxRimDirection1 );
    vec3 pmxRimViewDir2 = normalize( mat3( viewMatrix ) * pmxRimDirection2 );
    outgoingLight += pmxRimEdge * 0.06 * (
        pmxRimColor1 * pmxRimIntensity1 * max( dot( normal, pmxRimViewDir1 ), 0.0 ) +
        pmxRimColor2 * pmxRimIntensity2 * max( dot( normal, pmxRimViewDir2 ), 0.0 )
    );

    #include <opaque_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
    #include <dithering_fragment>
}
`;

/** 确保材质具备灯光面板与高光面板所需的全部 uniform，避免外部更新时报错 */
function ensureLightingUniforms(material) {
    const u = material.uniforms || (material.uniforms = {});
    if (!u.pmxStandardLighting) u.pmxStandardLighting = { value: 0 };
    if (!u.pmxFillUsesKeyShadow) u.pmxFillUsesKeyShadow = { value: 0 };
    if (!u.pmxFillKeyFacingRange) u.pmxFillKeyFacingRange = { value: new Vector2(-0.3, 0.3) };
    for (const index of [1, 2]) {
        if (!u[`pmxRimColor${index}`]) u[`pmxRimColor${index}`] = { value: new Color('#ffffff') };
        if (!u[`pmxRimIntensity${index}`]) u[`pmxRimIntensity${index}`] = { value: 0 };
        if (!u[`pmxRimDirection${index}`]) u[`pmxRimDirection${index}`] = { value: new Vector3(0, 0, -1) };
    }
    if (!u.testSpecularEnabled) u.testSpecularEnabled = { value: 0 };
    if (!u.testSpecularColor) u.testSpecularColor = { value: new Color('#ffffff') };
    if (!u.testSpecularIntensity) u.testSpecularIntensity = { value: 0.3 };
    if (!u.testSpecularShininess) u.testSpecularShininess = { value: 30 };
}

/**
 * 将现有 PMX 头发材质原地升级为 Blender 专用头发着色器。
 * 保留原有 map / uniforms / isMMDToonMaterial 标记，确保骨骼蒙皮、阴影与灯光面板完全兼容。
 */
export function applyBlenderHairShader(material) {
    if (!material) return false;
    ensureLightingUniforms(material);
    material.vertexShader = BLENDER_HAIR_VERTEX_SHADER;
    material.fragmentShader = BLENDER_HAIR_FRAGMENT_SHADER;
    material.transparent = false;
    material.depthWrite = true;
    material.alphaToCoverage = false;
    material.side = DoubleSide;
    // alphaTest=0.05 供 Three.js 阴影深度通道（MeshDepthMaterial）裁剪发丝投影
    material.alphaTest = 0.05;
    if (material.uniforms?.alphaTest) material.uniforms.alphaTest.value = 0.05;
    material.extensions = { ...material.extensions, derivatives: true };
    if (material.map) {
        material.map.anisotropy = 16;
        material.map.needsUpdate = true;
    }
    material.userData = { ...material.userData, blenderHairShader: true };
    material.needsUpdate = true;
    return true;
}

export { BLENDER_HAIR_VERTEX_SHADER, BLENDER_HAIR_FRAGMENT_SHADER };
