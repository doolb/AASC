// 所有布景材质都在色调映射之前使用同一个观察空间基准。深度差换回花房局部单位，
// 因此换身高或只拉近镜头不会让固定物件从明处突然落进暗处。边缘高光单独保留。
const depthLighting = `
    uniform float unit, focusDepth;
    vec3 greenhouseDepth(vec3 color, float viewDepth, float edge) {
        float delta = (viewDepth - focusDepth) / unit;
        float nearWeight = 1. - smoothstep(-2.4, -.24, delta);
        float farWeight = smoothstep(1.05, 4.9, delta);
        float luma = dot(color, vec3(.2126, .7152, .0722));
        float bright = smoothstep(.3, 1.55, luma);
        #if defined(GREENHOUSE_PLANT) && !defined(GREENHOUSE_PETAL)
            // 只压低近处叶丛的底色。花瓣恢复原版的近景光照，轮廓由曲面朝向决定。
            const float sky = .48;
            float glint = .49 * edge + .20 * bright;
        #else
            const float sky = 1.;
            float glint = .58 * edge + .23 * bright;
        #endif
        // 近处留一点来自天窗的漫反射，避免暗绿叶片在背光时糊成黑块。
        vec3 shade = color * mix(sky * vec3(.52, .56, .59), vec3(1.), glint)
                   + sky * vec3(.003, .005, .005) * (1. - smoothstep(.01, .16, luma));
        // 远处适度收敛明暗跨度并叠加清透的青白散射光，兼顾景深层次与通透空气感。
        vec3 distant = mix(color, vec3(luma), .07) * vec3(.66, .71, .77)
                     + vec3(.048, .082, .098);
        return mix(mix(color, shade, nearWeight), distant, farWeight);
    }
`;

// 花叶共用两张线性数据纹理。前两个通道记录表面坡度，后两个通道记录局部颜色和透光量。
// 只在建场时采样一次，移动时由纹理的多级过滤抑制细脉闪烁，不在每个片元里重复画叶脉。
function plantMap(T, petal) {
    const size = 256;
    const height = new Float32Array(size*size);
    const data = new Uint8ClampedArray(size*size*4);
    const { abs, sin, cos, exp, round } = Math;
    const ridge = x => exp(-x*x);
    for (let y=0;y<size;++y) for (let x=0;x<size;++x) {
        const i = y*size+x;
        const u = (x+.5)/size*2-1, v = (y+.5)/size;
        const d = abs(u);
        const grain = sin(159*u+33*v)*sin(183*v+29*u)+.44*cos(231*v-91*u);
        if (petal) {
            // 丝状纹理由根部向外舒展。折扇形褶皱越靠近薄边越明显，根部的颜色较浓。
            const phase = u*(1.04-.19*v)+.026*sin(v*4+u*5)+.013*sin(13*u+6*v);
            const fold = sin(phase*18+1.1*cos(7*phase));
            const rib = cos(43*phase+2.4*sin(16*phase));
            const filament = sin(127*phase+2*cos(32*phase+v*2));
            height[i] = (.23*fold+.084*rib+.019*filament)*(.51+.49*v)+.004*grain;
            data[4*i+2] = 125 + 31*fold + 20*rib + 13*filament + 4*grain + 19*d;
            data[4*i+3] = 29 + 147*v + 54*d*d + 22*fold + 9*filament;
            continue;
        }
        // 主叶脉逐渐变细，左右侧脉错开并向叶尖弯曲。脉管隆起，纤维厚处透光量低。
        const mid = ridge(u/(.012+.029*(1-v)));
        const arc = (v-.254*d+.068*d*d)*7.5+.16*sin(12*v)+.09*sin(5*u+17*v);
        const branch = ridge((arc-round(arc))*17)*(1-.82*d*d)*Math.min(1,d*25);
        const twig = arc+.62*(d-.31)+.073*sin(11*d-5*v);
        const split = ridge((twig-round(twig))*21)*Math.max(0,1-9*(d-.56)**2);
        const cells = sin(arc*6.283)*cos(21*u+13*v+.85*sin(23*v));
        const fine = cos(arc*19+9*u+.8*sin(28*u+14*v));
        height[i] = .27*mid+.104*branch+.041*split+.053*cells+.015*fine+.017*grain;
        data[4*i+2] = 86+161*mid+91*branch+41*split+18*cells+8*fine+7*grain+18*d*d;
        data[4*i+3] = 113+74*v+52*d*d-110*mid-67*branch-23*split+18*cells+10*fine;
    }
    // 中心差分在纹理边界处钳制到同一片花叶内部，避免边缘串色。
    for (let y=0;y<size;++y) for (let x=0;x<size;++x) {
        const i = y*size+x;
        const dx = height[x ? i-1 : i] - height[x<size-1 ? i+1 : i];
        const dy = height[y ? i-size : i] - height[y<size-1 ? i+size : i];
        data[4*i] = 128+dx*310;
        data[4*i+1] = 128+dy*260;
    }
    const map = new T.DataTexture(new Uint8Array(data.buffer),size,size);
    map.name = petal ? 'GreenhousePetalDetail' : 'GreenhouseLeafDetail';
    map.generateMipmaps = true;
    map.minFilter = T.LinearMipmapLinearFilter;
    map.magFilter = T.LinearFilter;
    map.anisotropy = 4;
    map.needsUpdate = true;
    return map;
}

// 沿用 Three.js 的灯光循环、距离衰减、聚光灯和阴影采样。主光和补光只共用投影时，
// 第二盏方向光没有单独的贴图，把第一个投影系数留给它。独立投影仍走 Three.js 原路径。
function lightLoop(T) {
    const chunk = T.ShaderChunk.lights_fragment_begin;
    const key = /directLight\.color \*= ([^\n]*getShadow\( directionalShadowMap[^\n]+;)\s*#endif/u;
    const lamp = 'getPointLightInfo( pointLight, geometryPosition, directLight );';
    const direct = 'RE_Direct( directLight,';
    if (!key.test(chunk) || !chunk.includes(lamp) || !chunk.includes(direct)) {
        throw new Error('花房 PBR 缺少方向光、点光或直接光扩展位置');
    }
    // Three.js 已按光源半径和聚光锥算出可见性。超出范围就跳过 GGX 和透光计算。
    // 不能用法线朝向剔除背光，花叶在背面入射时仍然需要计算透射。
    const lit = chunk.replaceAll(direct,'if (directLight.visible) '+direct);
    return 'float greenhouseVisibility = 1.;\n' + lit.replace(key, (_,sample) => `
        greenhouseVisibility = ${sample}
        directLight.color *= greenhouseVisibility;
        #elif UNROLLED_LOOP_INDEX == 1
            if (shareKeyShadow) directLight.color *= greenhouseVisibility;
        #endif`).replace(lamp, `${lamp}
        // 保留近距离烛光的柔和衰减，避免几厘米内的黄铜和织物整片溢出。
        directLight.color /= 1. + .22*directLight.color;`);
}

// 花叶的正面照明和镜面反射全部交给内建的物理材质。薄片只在物理材质已算好光线的
// 颜色、阴影和衰减后，额外计算包裹叶缘的漫反射及从背面穿过薄片的光。
const plantShading = `
    uniform sampler2D plantMap;
    uniform float transmissionStrength;
    vec3 transmitted = vec3(0.);

    // 局部纹理导数随每片花叶的弯曲、旋转和非等比缩放变化，微小叶脉在远处自然滤除。
    vec3 plantNormal(vec3 n, vec2 slope) {
        vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
        vec2 du = dFdx(vPlant.xy), dv = dFdy(vPlant.xy);
        vec3 a = cross(dy,n), b = cross(n,dx);
        vec3 t = a*du.x + b*dv.x;
        vec3 s = a*du.y + b*dv.y;
        float scale = inversesqrt(max(1.e-14,max(dot(t,t),dot(s,s))));
        return normalize(n+scale*(t*slope.x+s*slope.y));
    }

    void plantLight(const in IncidentLight lamp, const in vec3 point, const in vec3 n, const in vec3 view,
                    const in vec3 coat, const in PhysicalMaterial m, inout ReflectedLight result) {
        RE_Direct_Physical(lamp,point,n,view,coat,m,result);
        float incident = dot(n,lamp.direction);
        float forward = max(0.,-dot(view,lamp.direction));
        float scatter = smoothstep(.04,.84,forward)*(.68+.64*forward*forward);
        transmitted += lamp.color * max(-incident,0.) * scatter;
        #ifndef GREENHOUSE_PETAL
            float wrap = max(0.,(incident+.21)/1.21) - max(0.,incident);
            result.directDiffuse += lamp.color * wrap * BRDF_Lambert(m.diffuseColor);
        #endif
    }
    #undef RE_Direct
    #define RE_Direct plantLight
`;

const plantSurface = `
    vec4 pattern = texture2D(plantMap,vPlant.xy);
    vec2 slope = (pattern.rg*255.-128.)/127.;
    #ifdef GREENHOUSE_PETAL
        slope *= .32;
    #endif
    normal = plantNormal(normal,slope);
    float rim = pow(1.-saturate(dot(normal,normalize(vViewPosition))),3.);
    vec3 pigment = max(vec3(0.),diffuseColor.rgb);
    #ifdef GREENHOUSE_PETAL
        vec3 dye = pigment*(.96+.08*pattern.b);
        // 花心下部略暗，卷边保留原版的轻微反射。颜料、瓣层和厚度均来自原来的曲面。
        diffuseColor.rgb = dye*(.78+.22*smoothstep(0.,.48,vRoom.y)) + .005*rim + vec3(.007,.011,.005);
    #else
        vec3 pale = sqrt(pigment);
        float vein = smoothstep(.417,.81,pattern.b);
        diffuseColor.rgb = (pigment+pale*vec3(.085,.113,.139))*(.73+.54*pattern.b);
        diffuseColor.rgb += vec3(.136,.163,.073)*vein*(.86-.38*vPlant.y);
        roughnessFactor += .12*vein;
    #endif
`;

const plantReflection = `
    vec3 through = transmitted*RECIPROCAL_PI*pattern.a*vPlant.z*transmissionStrength;
    #ifdef GREENHOUSE_PETAL
        // 只透过瓣尖和两侧薄边。对叠瓣的强漫反射做平滑压缩，避免近处白花丢失折痕。
        float tip = smoothstep(.56,.94,vPlant.y);
        float side = smoothstep(.72,.99,abs(2.*vPlant.x-1.))*smoothstep(.18,.60,vPlant.y);
        totalDiffuse += through*dye*max(tip,.6*side);
        totalDiffuse /= 1.+.32*max(dot(totalDiffuse,vec3(.2126,.7152,.0722))-.62,0.);
        totalDiffuse *= 1.-.36*rim;
    #else
        // 保持用户确认的阴面和向阳面亮度。只提亮叶面漫反射，逆光与蜡质高光不跟着翻倍。
        float shade = 1.-smoothstep(0.,.13,dot(totalDiffuse,vec3(.2126,.7152,.0722)));
        totalDiffuse += .225*shade*pale*getAmbientLightIrradiance(ambientLightColor)*RECIPROCAL_PI;
        totalDiffuse *= 2.40;
        vec3 filterColor = mix(pale,pale.g*vec3(.90,1.,.28),.72);
        totalDiffuse += through*filterColor*vec3(.96,1.06,.54);
    #endif
`;

export function createGreenhouseLighting(T) {
    const shareKeyShadow = { value: false };
    const depthUniforms = { unit: { value: 1 }, focusDepth: { value: 0 } };

    function plant(kind) {
        const petal = kind === 'petal';
        return {
            // 花瓣的表皮比叶片更粗糙，镜面反射较弱。两者均不需要额外的透明渲染。
            options: { roughness:petal ? .71 : .48, specularIntensity:petal ? .31 : .50,
                envMapIntensity:petal ? .13 : .073, vertexColors:true },
            defines: petal ? { GREENHOUSE_PLANT:1, GREENHOUSE_PETAL:1 } : { GREENHOUSE_PLANT:1 },
            uniforms: { plantMap:{ value:plantMap(T,petal) }, transmissionStrength:{ value:1 } },
            attributes: 'attribute vec3 plantData;',
            varyings: 'varying vec3 vPlant;',
            transfer: 'vPlant = plantData;',
            declarations: plantShading,
            surface: plantSurface,
            reflection: plantReflection,
            output: 'outgoingLight = greenhouseDepth(outgoingLight,vViewPosition.z,rim);'
        };
    }

    return { depthLighting, depthUniforms, shareKeyShadow, lightLoop:lightLoop(T), plant };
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
