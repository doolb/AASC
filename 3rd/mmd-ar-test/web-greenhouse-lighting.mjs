// 三维布景与 PMX 共用 WebGLRenderer 注册的光源和阴影贴图。保留原来的纹样和水波着色，
// 在程序化材质的线性颜色上叠加真实照明，最后仍由 Three.js 或 AO 通道进行色调映射。
const illumination = `
    #include <common>
    #include <packing>
    #include <lights_pars_begin>
    #include <shadowmap_pars_fragment>
    uniform bool shareKeyShadow;

    // 法线、光向量、视向量都在观察空间中计算。点光的距离按实际世界单位衰减。
    void addLight(in vec3 n, in vec3 reflection, in vec3 direction, in vec3 color,
                  inout vec3 irradiance, inout vec3 highlight) {
        float cosine = max(0.,dot(n,direction));
        irradiance += color*cosine;
        highlight += color*pow(max(dot(reflection,direction),0.),24.)*cosine;
    }
    vec3 roomLight(vec3 n, vec3 eye, out vec3 highlight) {
        vec3 reflected = reflect(-normalize(eye),n);
        vec3 energy = getAmbientLightIrradiance(ambientLightColor);
        highlight = vec3(0.);
        #if NUM_HEMI_LIGHTS > 0
        #pragma unroll_loop_start
        for ( int i = 0; i < NUM_HEMI_LIGHTS; i ++ ) {
            energy += getHemisphereLightIrradiance(hemisphereLights[ i ],n);
        }
        #pragma unroll_loop_end
        #endif
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
            DirectionalLightShadow projection;
        #endif
        #if NUM_DIR_LIGHTS > 0
            float visibility;
            float mainVisibility = 1.;
            // Three.js 把投影光源排在前面，每盏光只受自己的遮挡影响。
            // 仅在面板选择补光复用主光时，把第一个投影结果传给第二盏光。
            #pragma unroll_loop_start
            for ( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {
                visibility = 1.;
                #if defined(USE_SHADOWMAP) && (UNROLLED_LOOP_INDEX < NUM_DIR_LIGHT_SHADOWS)
                    projection = directionalLightShadows[ i ];
                    if (receiveShadow) {
                        visibility = getShadow(directionalShadowMap[ i ], projection.shadowMapSize,
                            projection.shadowBias, projection.shadowRadius, vDirectionalShadowCoord[ i ]);
                    }
                    #if UNROLLED_LOOP_INDEX == 0
                        mainVisibility = visibility;
                    #endif
                #elif UNROLLED_LOOP_INDEX == 1
                    if (shareKeyShadow) visibility = mainVisibility;
                #endif
                addLight(n, reflected, directionalLights[ i ].direction,
                    directionalLights[ i ].color*visibility, energy, highlight);
            }
            #pragma unroll_loop_end
        #endif
        #if NUM_POINT_LIGHTS > 0
            IncidentLight lamp;
            #pragma unroll_loop_start
            for ( int i = 0; i < NUM_POINT_LIGHTS; i ++ ) {
                getPointLightInfo(pointLights[ i ], -eye, lamp);
                // 烛火附近限制漫反射能量，避免几厘米内的黄铜和织物整片溢出。
                addLight(n, reflected, lamp.direction, lamp.color/(1.+lamp.color*.22),energy,highlight);
            }
            #pragma unroll_loop_end
        #endif
        return energy*RECIPROCAL_PI;
    }
`;

export function createGreenhouseLighting(T) {
    const shareKeyShadow = { value: false };
    const vertex = `
        vec3 transformedNormal = vN;
        vec4 worldPosition = modelMatrix * point;
        #include <shadowmap_vertex>
    `;
    function material({ uniforms, vertexShader, fragmentShader, ...options }) {
        // 只克隆 Three 的内建光照参数，时钟和纹理沿用各模块的共享引用。
        return new T.ShaderMaterial({
            ...options,
            lights: true,
            uniforms: { ...T.UniformsUtils.clone(T.UniformsLib.lights), ...uniforms, shareKeyShadow },
            vertexShader: `#include <common>
                #include <shadowmap_pars_vertex>
                ${vertexShader}`,
            fragmentShader: illumination + fragmentShader
        });
    }
    return { vertex, material, shareKeyShadow };
}

// 花房投影只取有实体的范围，排除窗外背景、地面远端和动态雨幕。
// 用当前光线的三个正交轴投影包围盒，比以整间屋子的对角线作为正方形边长保留更多精度。
export function createGreenhouseShadows(T, root, lighting) {
    const local = new T.Box3();
    root.updateMatrixWorld(true);
    root.traverse(node => {
        if (node.isMesh && node.castShadow) local.expandByObject(node);
    });
    const bounds = new T.Box3();
    const center = new T.Vector3(), half = new T.Vector3(), pivot = new T.Vector3();
    const direction = new T.Vector3(), xAxis = new T.Vector3(), yAxis = new T.Vector3();
    const extent = axis => Math.abs(axis.x)*half.x + Math.abs(axis.y)*half.y + Math.abs(axis.z)*half.z;
    const expand = new T.Vector3();
    let adapted = false;

    function fit(light, multiplier) {
        direction.subVectors(light.position, light.target.position).normalize();
        xAxis.crossVectors(light.shadow.camera.up, direction);
        if (xAxis.lengthSq() < 1e-8) xAxis.set(1,0,0);
        xAxis.normalize();
        yAxis.crossVectors(direction,xAxis).normalize();
        const pad = root.scale.x*.14;
        const x = (extent(xAxis)+pad)*multiplier;
        const y = (extent(yAxis)+pad)*multiplier;
        const z = extent(direction)+pad;
        // 平移方向光的光源和目标，方向保持不变。留出光源与最外层柱子之间的深度。
        light.target.position.copy(center);
        light.position.copy(center).addScaledVector(direction,z+pad);
        const camera = light.shadow.camera;
        camera.left = -x;
        camera.right = x;
        camera.top = y;
        camera.bottom = -y;
        camera.near = Math.max(.001,pad*.5);
        camera.far = z*2+pad;
        camera.updateProjectionMatrix();
    }

    function sync({ model, keyLight, fillLight, plane, enabled, share, multiplier, restore }) {
        lighting.shareKeyShadow.value = share;
        plane.visible = enabled && !root.visible;
        if (!root.visible || !enabled || !model) {
            if (adapted && model) restore(model);
            adapted = false;
            return;
        }
        root.updateWorldMatrix(true,false);
        bounds.copy(local).applyMatrix4(root.matrixWorld);
        model.getWorldPosition(pivot);
        expand.set(.71,1.06,.71).multiplyScalar(root.scale.x);
        bounds.expandByPoint(center.copy(pivot).add(expand));
        bounds.expandByPoint(center.copy(pivot).sub(expand));
        bounds.getCenter(center);
        bounds.getSize(half).multiplyScalar(.5);
        if (keyLight.castShadow) fit(keyLight,multiplier);
        if (fillLight.castShadow) fit(fillLight,multiplier);
        adapted = true;
    }
    return { sync };
}
