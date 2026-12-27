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
        // 远处减弱明暗跨度，叠加少量偏冷的散射光，保持水色与窗花可辨。
        vec3 distant = mix(color, vec3(luma), .08) * vec3(.51, .55, .61)
                     + vec3(.039, .067, .081);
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

// 三维布景与 PMX 共用 WebGLRenderer 注册的光源和阴影贴图。保留原来的纹样和水波着色，
// 在程序化材质的线性颜色上叠加真实照明，最后仍由 Three.js 或 AO 通道进行色调映射。
const illumination = `
    #include <common>
    #include <packing>
    #include <lights_pars_begin>
    #include <shadowmap_pars_fragment>
    uniform bool shareKeyShadow;

    #ifdef GREENHOUSE_PLANT
        // 每个片元的透射光只累积一次，沿用正面照明已经采样的投影与距离衰减。
        vec3 transmitted, plantView;
    #endif

    // 法线、光向量、视向量都在观察空间中计算。点光的距离按实际世界单位衰减。
    void addLight(in vec3 n, in vec3 reflection, in vec3 direction, in vec3 color,
                  inout vec3 irradiance, inout vec3 highlight) {
        float incident = dot(n,direction);
        float reflected = max(dot(reflection,direction),0.);
        #ifdef GREENHOUSE_PLANT
            // 先检查灯是否在视线的对侧，再检查它是否照到薄片背面。
            // 两者满足时才累积透射，沿用这盏灯已经计算过的颜色、阴影和衰减。
            float forward = max(0.,-dot(plantView,direction));
            float scatter = smoothstep(.04,.84,forward)*(.68+.64*forward*forward);
            transmitted += color*max(-incident,0.)*scatter;
            #ifdef GREENHOUSE_PETAL
                irradiance += color*max(incident,0.);
            #else
                irradiance += color*max(0.,(incident+.21)/1.21);
            #endif
            highlight += color*pow(reflected,13.)*max(0.,incident);
        #else
            float cosine = max(0.,incident);
            irradiance += color*cosine;
            highlight += color*pow(reflected,24.)*cosine;
        #endif
    }
    vec3 roomLight(vec3 n, vec3 eye, out vec3 highlight) {
        vec3 reflected = reflect(-normalize(eye),n);
        vec3 energy = getAmbientLightIrradiance(ambientLightColor);
        highlight = vec3(0.);
        #ifdef GREENHOUSE_PLANT
            plantView = normalize(eye);
            // 环境光和半球光已经照亮了花叶本身，没有明确的背光方向。
            transmitted = vec3(0.);
        #endif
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
        #if NUM_SPOT_LIGHTS > 0
            IncidentLight windowLight;
            #pragma unroll_loop_start
            for ( int i = 0; i < NUM_SPOT_LIGHTS; i ++ ) {
                getSpotLightInfo(spotLights[ i ], -eye, windowLight);
                addLight(n, reflected, windowLight.direction, windowLight.color, energy, highlight);
            }
            #pragma unroll_loop_end
        #endif
        return energy*RECIPROCAL_PI;
    }
`;

// 纹理沿每片花瓣和叶片自身的坐标展开。用观察空间中的导数还原局部切线，
// 实例经过弯曲、旋转或非均匀缩放后，叶脉的高光方向仍然贴合几何表面。
const plantShading = `
    varying vec3 vPlant, vEye, vN, vP;
    varying vec4 vColor;
    uniform sampler2D plantMap;
    uniform float transmissionStrength;

    vec3 plantNormal(vec3 n, vec2 slope) {
        vec3 dx = dFdx(-vEye), dy = dFdy(-vEye);
        vec2 du = dFdx(vPlant.xy), dv = dFdy(vPlant.xy);
        vec3 a = cross(dy,n), b = cross(n,dx);
        vec3 t = a*du.x + b*dv.x;
        vec3 s = a*du.y + b*dv.y;
        float scale = inversesqrt(max(1.e-14,max(dot(t,t),dot(s,s))));
        return normalize(n+scale*(t*slope.x+s*slope.y));
    }

    vec3 shadePlant() {
        vec3 view = normalize(vEye);
        vec3 n = normalize(vN);
        if (dot(n,view)<0.) n = -n;
        vec4 pattern = texture2D(plantMap,vPlant.xy);
        vec2 slope = (pattern.rg*255.-128.)/127.;
        #ifdef GREENHOUSE_PETAL
            // 主折痕由原曲面决定。只用细褶调整柔光，避免整瓣出现密集的放射亮纹。
            slope *= .32;
        #endif
        n = plantNormal(n,slope);
        float rim = pow(1.-clamp(dot(n,view),0.,1.),3.);
        vec3 gloss;
        vec3 light = roomLight(n,vEye,gloss);
        vec3 pigment = max(vec3(0.),vColor.rgb);
        // 透光量由表皮、瓣层和入射光共同决定。它不改变像素覆盖或深度写入。
        vec3 through = transmitted*RECIPROCAL_PI*pattern.a*vPlant.z*transmissionStrength;
        #ifdef GREENHOUSE_PETAL
            // 直接使用每株的花色和每层的顶点颜料。沿用原版随植株高度变化的底色与暗边。
            vec3 dye = pigment*(.96+.08*pattern.b);
            vec3 base = dye*light*(.78+.22*smoothstep(0.,.48,vP.y));
            // 透光集中在瓣尖及两侧薄边，沿根部收回。用同一种颜料过滤背光，保留深粉和乳白的差别。
            float tip = smoothstep(.56,.94,vPlant.y);
            float side = smoothstep(.72,.99,abs(2.*vPlant.x-1.))*smoothstep(.18,.60,vPlant.y);
            base += through*dye*max(tip,.6*side);
            base /= 1.+.32*max(dot(base,vec3(.2126,.7152,.0722))-.62,0.);
            base += .007*gloss+(.005*rim+vec3(.007,.011,.005))*light;
            return greenhouseDepth(base*(1.-.36*rim),vEye.z,rim);
        #else
            // 叶绿素对蓝光的透过率低。嫩绿的散射光保留原株的色差，反射光随视线移动。
            vec3 pale = sqrt(pigment);
            float vein = smoothstep(.417,.81,pattern.b);
            vec3 dye = (pigment+pale*vec3(.085,.113,.139))*(.73+.54*pattern.b);
            dye += vec3(.136,.163,.073)*vein*(.86-.38*vPlant.y);
            vec3 base = dye*light;
            // 叶丛中间仍能反射天光。平滑抬起最暗的叶面，在强光下退出，关掉环境光也会归零。
            float shade = 1.-smoothstep(0.,.13,dot(base,vec3(.2126,.7152,.0722)));
            base += .225*shade*pale*getAmbientLightIrradiance(ambientLightColor)*RECIPROCAL_PI;
            // 阴面和向阳面一起提亮。只放大叶片的漫反射，后面的透光和蜡质高光保持原强度。
            base *= 2.40;
            vec3 filterColor = mix(pale, pale.g*vec3(.90,1.,.28),.72);
            base += through*filterColor*vec3(.96,1.06,.54);
            base += (.024+.074*rim)*gloss+vec3(.014,.021,.027)*rim*light;
            return greenhouseDepth(base,vEye.z,rim);
        #endif
    }
`;

export function createGreenhouseLighting(T) {
    const shareKeyShadow = { value: false };
    const depthUniforms = { unit: { value: 1 }, focusDepth: { value: 0 } };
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

    // 两个植物程序只给实例化花叶使用，石材、浴缸等材质不增加纹理采样和背光计算。
    function plantMaterial(kind, vertexShader, output) {
        const petal = kind === 'petal';
        return material({
            name: petal ? 'GreenhousePetal' : 'GreenhouseLeaf',
            defines: petal ? { GREENHOUSE_PLANT:1, GREENHOUSE_PETAL:1 } : { GREENHOUSE_PLANT:1 },
            extensions: { derivatives:true },
            side: T.DoubleSide,
            uniforms: { ...depthUniforms, plantMap:{ value:plantMap(T,petal) }, transmissionStrength:{ value:1 } },
            vertexShader,
            fragmentShader: depthLighting + plantShading + `
                void main() {
                    gl_FragColor = vec4(shadePlant(),1.);
                    ${output}
                }`
        });
    }

    // 彩窗使用原生 Lambert 的纹理、镂空、双面法线及阴影，只在线性出光处叠加相同的空气透视。
    function glazing(options) {
        const glass = new T.MeshLambertMaterial(options);
        glass.onBeforeCompile = shader => {
            Object.assign(shader.uniforms, depthUniforms);
            const output = '#include <opaque_fragment>';
            if (!shader.fragmentShader.includes(output)) throw new Error('花房彩窗缺少 Lambert 输出位置');
            // 灰褐的石框接受室内照明。用彩玻璃图案的粉紫色分量透出窗外日光，
            // 复用原贴图采样，让远处玫瑰窗在空气透视下也能保留花瓣颜色。
            shader.fragmentShader = depthLighting + shader.fragmentShader.replace(output,
                `float stained = smoothstep(-.04, .13, diffuseColor.b - diffuseColor.g);
                outgoingLight = greenhouseDepth(outgoingLight, vViewPosition.z, 0.);
                outgoingLight += stained * totalEmissiveRadiance * vec3(2.5, 1.8, 2.1);
                ${output}`);
        };
        return glass;
    }
    return { vertex, material, glazing, plantMaterial, depthLighting, depthUniforms, shareKeyShadow };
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
