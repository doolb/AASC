// 表面名称由建模位置决定，避免把浅色釉面当成金属，或把黄铜按普通颜料照亮。
// 静态合批与实例批次共用相同编码，前两项是标准材质的金属度和粗糙度。
function finish(metalness, roughness, family = 'solid', detail = 0) {
    return { family, data: [metalness,roughness,detail].map(value=>Math.round(value*255)) };
}
const finishes = {
    matte: finish(0,.81),
    soil: finish(0,.97),
    stone: finish(0,.76),
    marble: finish(0,.41),
    porcelain: finish(0,.21),
    glaze: finish(0,.31),
    clay: finish(0,.74),
    wax: finish(0,.58),
    wood: finish(0,.47,'wood'),
    stem: finish(0,.67),
    brass: finish(.96,.18),
    gilt: finish(.98,.14),
    bronze: finish(.82,.38),
    iron: finish(.78,.54),
    silk: finish(0,.55,'cloth'),
    cotton: finish(0,.88,'cloth'),
    crystal: finish(0,.11,'crystal'),
    bulb: finish(0,.32,'glow',.39),
    flame: finish(0,.52,'glow',.91)
};

// 从室内中心向四周取样。上部是天窗和拱肋，侧面是冷色窗格，地面反射石材的暖色。
// 按线性亮度保存，窗光、吊灯可以高于 1。Three.js 首次使用时预过滤，后续共用同一份 PMREM。
function roomEnvironment(T, gallery) {
    const width = 512, height = width/2;
    const data = new Uint16Array(width*height*4);
    const half = T.DataUtils.toHalfFloat;
    const { sin, cos, abs, max, min, exp, PI } = Math;
    const pulse = (x,k) => exp(-x*x*k);
    const { yaw, halfWidth, back, bay, panes } = gallery;
    const originZ = -1.15;
    const radius = originZ-back;
    const clamp = v=>max(0,min(1,v));
    // 每条纬线的仰角相同，避免在每个像素重复做三角与指数运算。
    const rows = Array.from({length:height},(_,row)=>{
        const pitch = ((row+.5)/height-.5)*PI;
        const rise = sin(pitch);
        return { tangent:Math.tan(pitch), vault:max(0,rise)**1.72, ground:max(0,-rise)**1.48,
            pendant:pulse(pitch-.76,54), sconce:pulse(pitch-.24,195), candleBand:pulse(pitch+.18,42) };
    });
    for (let col=0; col<width; ++col) {
        const angle = ((col+.5)/width-.5)*2*PI + yaw;
        const x = cos(angle), z = sin(angle);
        const side = halfWidth / max(.001,abs(x));
        const rear = radius / max(.001,-z);
        const span = min(side,rear,3.75);
        const lane = side < rear ? (radius+z*span)*panes/bay : (x*span+.9)/.6;
        const mullion = abs(sin(PI*lane));
        const post = abs(sin(PI*lane/panes));
        // 细窗格外再保留大块的明暗间隔，粗糙度较高时仍能从反射里读出一整排窗的方向。
        const frame = (.04+.96*clamp((mullion-.18)*2.8))*(.025+.975*clamp((post-.32)*3.4));
        const roof = .12+.88*clamp((abs(sin(angle*6))-.17)*2.7);
        const chandelier = 16*pulse(x-.3,13);
        const wallLight = 9.5*pulse(post-.15,26);
        const tableGlow = 6.2*pulse(x-.78,15)*pulse(z-.62,15);
        for (let row=0; row<height; ++row) {
            const { tangent, vault, ground, pendant, sconce, candleBand } = rows[row];
            const y = span*tangent+1.22;
            const pane = frame*pulse(y-1.96,1.12);
            const sky = roof*vault;
            const gold = 1.45*pulse(y-1.92,160)+.36*pulse(y-.26,76);
            const lamp = chandelier*pendant+wallLight*sconce+tableGlow*candleBand;
            const i = (row*width+col)*4;
            // 拉开窗外清冷青蓝水光与室内暖琥珀灯火的色温对比，同时提亮穹顶透光。
            data[i]   = half(.023+1.32*pane+2.05*sky+.34*ground+lamp+gold);
            data[i+1] = half(.017+1.92*pane+2.12*sky+.23*ground+.54*lamp+.56*gold);
            data[i+2] = half(.012+2.26*pane+2.28*sky+.15*ground+.18*lamp+.27*gold);
            data[i+3] = half(1);
        }
    }
    const map = new T.DataTexture(data,width,height,T.RGBAFormat,T.HalfFloatType);
    map.name = 'GreenhouseWindowReflection';
    map.mapping = T.EquirectangularReflectionMapping;
    map.colorSpace = T.LinearSRGBColorSpace;
    map.magFilter = map.minFilter = T.LinearFilter;
    map.wrapS = T.RepeatWrapping;
    map.needsUpdate = true;
    return map;
}

// 几何和实例都以花房局部坐标采样，缩放 PMX 或移动相机时，纹理会跟着物件走。
const roomPosition = `
    vRoom = transformed;
    #ifdef USE_INSTANCING
        vRoom = (instanceMatrix * vec4(transformed,1.)).xyz;
    #endif
`;
const wood = `
    // 箱体的长边和曲线桌腿的长度方向都沿 U。V 方向取整周期，顺着管面绕一圈不会出现纹理接缝。
    float along = vUv.x*6.283185;
    float across = vUv.y*6.283185;
    float warp = .71*sin(along*.64+2.*across)+.42*sin(2.*along+across);
    float phase = across*7.+warp+1.35*sin(3.*across+along*.33);
    float visibility = 1.-smoothstep(.9,3.1,fwidth(phase));
    float grain = .62*sin(phase)+.38*sin(3.*across+warp);
    float pore = pow(.5+.5*cos(phase),6.);
    diffuseColor.rgb *= 1.+visibility*(.105*grain-.11*pore);
    roughnessFactor += .047*visibility*grain;
`;
const weave = `
    // 毛巾和浴袍使用不同线密度和光泽，斜看时保留织物纤维的柔和亮边。
    vec2 thread = (vRoom.xy + vRoom.z*vec2(.67,.89))*mix(1820.,890.,vFinish.g);
    vec2 filtered = 1.-smoothstep(vec2(.9),vec2(3.1),fwidth(thread));
    float weave = dot(sin(thread),filtered)*.5;
    diffuseColor.rgb *= 1.+.10*weave;
    roughnessFactor += .045*weave;
`;

// 没有额外渲染通道。用三维环境反射代替写死的高光色带，保留衣物、釉面和金边的受光差别。
function furnishing(family) {
    const options = {
        solid: { envMapIntensity:1.07 },
        wood: { clearcoat:.13, clearcoatRoughness:.33, envMapIntensity:.27 },
        cloth: { sheen:.48, sheenColor:0xffddc9, sheenRoughness:.72, envMapIntensity:.22 },
        crystal: { ior:1.61, transparent:true, opacity:.63, depthWrite:false, envMapIntensity:1.75 },
        glow: { emissive:0xffffff, emissiveIntensity:4, envMap:null }
    };
    const surface = {
        wood,
        solid: `
            // 颜料色转换为有色导体的反射色，避免背向天窗时抛光铜呈黑色。
            diffuseColor.rgb = mix(diffuseColor.rgb,sqrt(diffuseColor.rgb),.23*metalnessFactor);`,
        cloth: weave,
        crystal: 'diffuseColor.rgb *= .56;',
        glow: `
            totalEmissiveRadiance *= diffuseColor.rgb*vFinish.b;
            diffuseColor.rgb *= .11;`
    };
    const glow = family==='glow';
    return {
        physical: family==='wood' || family==='cloth' || family==='crystal',
        defines: family==='wood' ? { USE_UV:1 } : {},
        options: { ...options[family], vertexColors:true },
        attributes: 'attribute vec3 surfaceData;',
        varyings: 'varying vec3 vFinish;',
        transfer: 'vFinish = surfaceData;',
        surface: `
            metalnessFactor = vFinish.r;
            roughnessFactor = vFinish.g;
            ${surface[family]}`,
        // 木材、釉面和石材主要从室内漫反射获得亮度，金属主要靠镜面反射表现轮廓。
        radiance: family==='solid' ? 'radiance *= mix(.23,1.,metalnessFactor);' : '',
        reflection: glow ? '' : `
            totalDiffuse *= .74+.26*smoothstep(0.,.48,vRoom.y);
            totalDiffuse /= 1.+.32*max(dot(totalDiffuse,vec3(.2126,.7152,.0722))-.62,0.);`,
        output: glow ? '' : `
            float edge = pow(1.-saturate(dot(normal,geometryViewDir)),3.);
            outgoingLight = greenhouseDepth(outgoingLight,vViewPosition.z,max(edge,metalnessFactor*.57));`
    };
}

// 基于本项目的 Three.js 着色器片段扩展。升级 Three.js 时若插入点变动，应在编译和单测中明确报错。
function insert(source, key, code, replace = false) {
    if (!code) return source;
    const tag = '#include <'+key+'>';
    if (!source.includes(tag)) throw new Error('花房 PBR 缺少着色器片段 '+key);
    return source.replace(tag,()=>replace ? code : tag+'\n'+code);
}

export function createGreenhousePbr(T, lighting, gallery) {
    const environment = roomEnvironment(T,gallery);
    const { depthUniforms, depthLighting, shareKeyShadow, lightLoop } = lighting;
    const batches = new Map();

    // 保持标准材质的法线变换、主补光、GGX、阴影与最终色彩输出。各类表面仅扩展需要的步骤。
    function material(name, {
        physical = true, options = {}, uniforms = {}, defines = {},
        attributes = '', varyings = '', transfer = '', declarations = '',
        surface = '', radiance = '', reflection = '', output = 'outgoingLight = greenhouseDepth(outgoingLight,vViewPosition.z,0.);'
    } = {}) {
        const Type = physical ? T.MeshPhysicalMaterial : T.MeshStandardMaterial;
        const mat = new Type({
            name, fog:false, side:T.DoubleSide, envMap:environment, roughness:.45, metalness:0, ...options
        });
        Object.assign(mat.defines,defines);
        // 只保存花房额外的共享参数。灯光、阴影、环境贴图仍由 WebGLRenderer 维护。
        mat.uniforms = { ...depthUniforms, shareKeyShadow, ...uniforms };
        mat.customProgramCacheKey = ()=>'greenhouse-pbr/'+name;
        mat.onBeforeCompile = program => {
            Object.assign(program.uniforms,mat.uniforms);
            const shared = 'varying vec3 vRoom;\n'+varyings;
            let vertex = insert(program.vertexShader,'common',shared+'\n'+attributes);
            vertex = insert(vertex,'project_vertex',roomPosition+transfer);
            let fragment = insert(program.fragmentShader,'common',shared+'\nuniform bool shareKeyShadow;\n'+depthLighting);
            fragment = insert(fragment,'lights_physical_pars_fragment',declarations);
            fragment = insert(fragment,'normal_fragment_maps',`
                if (dot(normal,vViewPosition)<0.) normal = -normal;
                ${surface}`);
            fragment = insert(fragment,'lights_fragment_begin',lightLoop,true);
            // 半球光与环境光已提供室内漫反射。只取预过滤贴图的镜面辐射，防止重复照亮阴面。
            fragment = insert(fragment,'lights_fragment_maps',`
                iblIrradiance = vec3(0.);
                #ifdef USE_ENVMAP
                    ${radiance}
                    // 跟随面板环境光和上下半球亮度。全暗时不会只剩一圈明亮的环境贴图。
                    float roomLight = saturate(dot(irradiance,vec3(.2126,.7152,.0722))*.64);
                    radiance *= roomLight;
                    #ifdef USE_CLEARCOAT
                        clearcoatRadiance *= roomLight;
                    #endif
                #endif`);
            fragment = insert(fragment,'transmission_fragment',reflection);
            fragment = insert(fragment,'opaque_fragment',output+'\n#include <opaque_fragment>',true);
            program.vertexShader = vertex;
            program.fragmentShader = fragment;
        };
        return mat;
    }

    function batch(family) {
        if (!batches.has(family)) {
            const plant = family==='petal' || family==='leaf';
            const label = 'Greenhouse'+family[0].toUpperCase()+family.slice(1);
            batches.set(family, material(label,plant ? lighting.plant(family) : furnishing(family)));
        }
        return batches.get(family);
    }

    // 彩玻璃按纹样镂空，粉紫、暖金、奶油与浅青彩玻璃片均透出明亮天光，保留深色石框与铅条轮廓。
    function glazing(options) {
        return material('GreenhouseStainedGlass',{
            options: { side:T.FrontSide, roughness:.31, ior:1.52, envMapIntensity:.28, ...options },
            output: `
                float glassLuma = dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
                float rosy = smoothstep(-.03,.11,diffuseColor.b-diffuseColor.g);
                float aqua = smoothstep(-.01,.08,min(diffuseColor.g,diffuseColor.b)-diffuseColor.r);
                float sunlit = smoothstep(.52,.82,glassLuma);
                float stained = max(max(rosy,aqua),sunlit);
                outgoingLight = greenhouseDepth(outgoingLight,vViewPosition.z,0.);
                vec3 backlight = mix(vec3(1.65,1.48,1.32),vec3(2.35,1.85,2.08),rosy);
                outgoingLight += stained*totalEmissiveRadiance*backlight;`
        });
    }

    // 透明曲面使用单层覆盖率和物理反射，避免在 AO 与时域合成之前再抓取一张全场景折射图。
    function liquid(name, clock, surface, options = {}, waveCenter) {
        return material(name,{
            options:{ ior:1.333, roughness:.14, transparent:true, depthWrite:false, envMapIntensity:1.24, ...options },
            uniforms:waveCenter ? { t:clock, waveCenter:{ value:waveCenter } } : { t:clock },
            varyings:'varying vec2 vFlow;',
            transfer:'vFlow = uv;',
            declarations:waveCenter ? 'uniform float t; uniform vec2 waveCenter;' : 'uniform float t;',
            surface,
            output:'outgoingLight = mix(outgoingLight,greenhouseDepth(outgoingLight,vViewPosition.z,0.),.56);'
        });
    }

    // 玻璃上的水滴、地面涟漪和水柱落点的水花共用同一种水面反射模型。
    function droplets(opacity) {
        return material('GreenhouseDrops',{
            options: { color:0xd5f6ff, ior:1.333, roughness:.17, transparent:true, opacity,
                depthWrite:false, forceSinglePass:true }
        });
    }
    return { finishes, material, batch, glazing, liquid, droplets };
}
