// 花房的构件共用一套局部单位。静态构件在角色加载前合批，所有位置都相对花房根节点。
export function createGreenhouseKit(THREE, root, lighting) {
    const T = THREE;
    const TAU = Math.PI * 2;
    // 侧窗、壁灯和地面反射都以同一开间为基准，移动立柱时保持窗影与灯座对齐。
    const gallery = Object.freeze({ halfWidth: 2.58, back: -5, bay: 1.9, panes: 4, yaw: .145 });
    const zero = [0, 0, 0], one = [1, 1, 1];
    const v = point => new T.Vector3(...point);
    const clock = { value: 0 };
    const { depthLighting, depthUniforms, glazing } = lighting;
    const drawables = new Map();
    const flares = [];
    const templates = new Map();
    const pigments = new Map();

    // 每类物件有自己的种子。修改窗花的细节时，花瓣和雨滴的位置不随之改变。
    function random(seed) {
        let state = seed >>> 0;
        return () => {
            state = (Math.imul(1664525, state) + 1013904223) >>> 0;
            return state / 4294967296;
        };
    }
    const color = hex => {
        if (hex?.isColor) return hex;
        if (!pigments.has(hex)) pigments.set(hex, new T.Color(hex));
        return pigments.get(hex);
    };
    const cached = (key, make) => {
        if (!templates.has(key)) templates.set(key, make());
        return templates.get(key);
    };
    const place = (object, parent, at, rotation, size) => {
        object.position.fromArray(at);
        object.rotation.fromArray(rotation);
        object.scale.fromArray(size);
        parent.add(object);
        return object;
    };
    const group = (parent, name, at = zero, angle = 0) => {
        const node = place(new T.Group(), parent, at, [0, angle, 0], one);
        node.name = name;
        return node;
    };
    const mesh = (parent, geometry, material, at = zero, rotation = zero, size = one) => {
        const object = place(new T.Mesh(geometry, material), parent, at, rotation, size);
        object.receiveShadow = material.lights === true || material.isMeshLambertMaterial === true;
        return object;
    };

    // 窗面、地砖、水面使用运行时绘制的材质。无 DOM 的几何单测只需不透明采样值。
    function texture(width, height, paint, repeat = false) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        // 装饰纹样由大量短线组成，先在 CPU 画布完成，再一次性上传，避免和 WebGL 争用绘制队列。
        const context = canvas.getContext?.('2d', { willReadFrequently: true });
        let map;
        if (context) {
            paint(context, width, height);
            map = new T.CanvasTexture(canvas);
        } else {
            map = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
        }
        map.colorSpace = T.SRGBColorSpace;
        map.anisotropy = 4;
        if (repeat) map.wrapS = map.wrapT = T.RepeatWrapping;
        map.needsUpdate = true;
        return map;
    }

    // 所有自定义材质都输出线性颜色，由 Three.js 或已有的 AO 合成通道完成最终色调映射。
    const output = `
        #include <tonemapping_fragment>
        #include <colorspace_fragment>`;
    const vertex = lit => `
        varying vec2 vUv;
        varying vec3 vP, vEye, vN;
        void main(){
            vUv = uv;
            vP = position;
            vec4 point = vec4(position, 1.);
            vec4 view = modelViewMatrix * point;
            vEye = -view.xyz;
            vN = normalMatrix * normal;
            ${lit ? lighting.vertex : ''}
            gl_Position = projectionMatrix * view;
        }`;
    function shader(source, uniforms = {}, options = {}) {
        const { lightResponse = 0, depthResponse = 1, ...settings } = options;
        const lit = lightResponse > 0;
        const program = {
            side: T.DoubleSide,
            uniforms: { t: clock, ...depthUniforms, ...uniforms },
            vertexShader: vertex(lit),
            fragmentShader: `
                uniform float t;
                ${depthLighting}
                varying vec2 vUv;
                varying vec3 vP, vEye, vN;
                ${source}
                void main() {
                    gl_FragColor = paint();
                    ${lit ? `
                        vec3 n = normalize(vN);
                        if (dot(n,vEye)<0.) n = -n;
                        vec3 highlights;
                        vec3 diffuse = roomLight(n,vEye,highlights);
                        // 玻璃仍透出水下底色，湿地保留来自窗外的反射。
                        gl_FragColor.rgb *= mix(vec3(1.),diffuse,${lightResponse.toFixed(3)});
                        gl_FragColor.rgb += .028*highlights;
                    ` : ''}
                    ${depthResponse > 0 ? `
                        vec3 litColor = gl_FragColor.rgb;
                        gl_FragColor.rgb = mix(litColor, greenhouseDepth(litColor, vEye.z, 0.), ${depthResponse.toFixed(3)});
                    ` : ''}
                    ${output}
                }`,
            ...settings
        };
        return lit ? lighting.material(program) : new T.ShaderMaterial(program);
    }

    // 让花叶与其他实体使用同一套实例变换和阴影坐标。仅薄壁植物传递纹理坐标和透光权重。
    const solidVertex = `
            attribute vec4 pigment;
            varying vec4 vColor;
            varying vec3 vEye, vN, vP;
            #ifdef GREENHOUSE_PLANT
                attribute vec3 plantData;
                varying vec3 vPlant;
            #endif
            void main(){
                vec4 point = vec4(position,1.);
                vec3 n = normal;
                vColor = pigment;
                #ifdef GREENHOUSE_PLANT
                    vPlant = plantData;
                #endif
                #ifdef USE_INSTANCING
                    point = instanceMatrix * point;
                    mat3 im = mat3(instanceMatrix);
                    n = im * (n / vec3(dot(im[0],im[0]),dot(im[1],im[1]),dot(im[2],im[2])));
                    vColor.rgb *= instanceColor;
                #endif
                vP = point.xyz;
                vec4 view = modelViewMatrix * point;
                vEye = -view.xyz;
                vN = normalMatrix * n;
                ${lighting.vertex}
                gl_Position = projectionMatrix * view;
            }`;
    // 让颜料、石材和黄铜在不同朝向上各有明暗。金属高光采用视线反射方向，
    // 暗边、天空的冷色反光和烛光的暖色高光只作用于布景，不接管 PMX 材质。
    const finishMaterial = lighting.material({
        side: T.DoubleSide,
        uniforms: depthUniforms,
        vertexShader: solidVertex,
        fragmentShader: `
            ${depthLighting}
            varying vec4 vColor;
            varying vec3 vEye, vN, vP;
            void main(){
                vec3 n = normalize(vN);
                vec3 view = normalize(vEye);
                if (dot(view,n)<0.) n = -n;
                float rim = pow(max(0.,1.-dot(view,n)),3.);
                float metal = clamp(vColor.a,0.,1.);
                vec3 sheen;
                vec3 light = roomLight(n,vEye,sheen);
                vec3 base = vColor.rgb * light;
                base *= .78 + .22*smoothstep(.0,.48,vP.y);
                // 光照叠加时柔化浅色织物与石柱上的强漫反射，金属反光单独保留。
                base /= 1. + .32 * max(dot(base, vec3(.2126,.7152,.0722)) - .62, 0.);
                base += .021*sheen+.012*rim*light;
                base *= 1.-rim*.5;
                if (metal > .0) {
                    vec3 r = inverseTransformDirection(reflect(-view,n),viewMatrix);
                    float line = pow(abs(cos(4.*r.y+1.9*r.x+.35)),18.);
                    float band = smoothstep(.03,.25,r.y);
                    vec3 spec = vec3(1.,.79,.54)*(.34*line*light+.52*sheen)
                         + vec3(.5,.73,.87)*pow(abs(r.x),12.)*.16*light;
                    base = mix(base,base*(.39+1.06*band)+spec,metal);
                }
                // 保留自发光的烛芯。普通物件在轮廓处少压暗，金边和花瓣仍能接住窗光。
                base = vColor.a>1. ? vColor.rgb * vColor.a
                                   : greenhouseDepth(base, vEye.z, max(rim,metal*.57));
                gl_FragColor = vec4(base,1.);
                ${output}
            }`
    });

    // 自定义曲面保留独立法线和 UV。采样函数可在位置后三项附加线性 RGB 染色。
    function surface(cols, rows, sample) {
        const count = (cols + 1) * (rows + 1);
        const points = new Float32Array(count * 3);
        const rgb = new Float32Array(count * 3);
        const uv = new Float32Array(count * 2);
        const indices = [];
        for (let j = 0; j <= rows; ++j) for (let i = 0; i <= cols; ++i) {
            const k = j * (cols + 1) + i, u = i / cols, w = j / rows;
            const [x, y, z, r = 1, g = 1, b = 1] = sample(u, w);
            points.set([x, y, z], k * 3);
            uv.set([u, w], k * 2);
            rgb.set([r, g, b], k * 3);
            if (i && j) {
                const a = k - cols - 2;
                indices.push(a, a + 1, k, a, k, k - 1);
            }
        }
        const geom = new T.BufferGeometry();
        geom.setAttribute('position', new T.BufferAttribute(points, 3));
        geom.setAttribute('uv', new T.BufferAttribute(uv, 2));
        geom.setAttribute('color', new T.BufferAttribute(rgb, 3));
        geom.setIndex(indices);
        geom.computeVertexNormals();
        return geom;
    }

    const temp = new T.Object3D();
    const solid = (parent, geometry, tint, at = zero, size = one, rotation = zero, finish = 0) => {
        temp.position.fromArray(at);
        temp.scale.fromArray(size);
        if (rotation.isQuaternion) temp.quaternion.copy(rotation);
        else temp.rotation.fromArray(rotation);
        temp.updateMatrix();
        parent.updateWorldMatrix(true, false);
        const matrix = new T.Matrix4().multiplyMatrices(parent.matrixWorld, temp.matrix);
        if (!drawables.has(geometry)) drawables.set(geometry, new Map());
        const finishes = drawables.get(geometry);
        if (!finishes.has(finish)) finishes.set(finish, []);
        finishes.get(finish).push({ geometry, matrix, tint: color(tint), finish });
    };
    const box = (p, at, size, tint, finish = 0, rot = zero) =>
        solid(p, cached('box', () => new T.BoxGeometry()), tint, at, size, rot, finish);
    const orb = (p, at, size, tint, finish = 0, rot = zero) => {
        // 水珠、细小花瓣和五金件在近景里也只有数个像素，不必与大号灯罩共用细分数。
        const dimensions = typeof size === 'number' ? [size, size, size] : size;
        const geometry = Math.max(...dimensions) < .038
            ? cached('bead', () => new T.SphereGeometry(1, 7, 4))
            : cached('sphere', () => new T.SphereGeometry(1, 12, 8));
        solid(p, geometry, tint, at, dimensions, rot, finish);
    };
    const cylinder = (p, at, top, base, height, tint, finish = 0, n = 16) => {
        const slope = top / base;
        const geom = cached('cylinder' + n + '/' + slope, () => new T.CylinderGeometry(slope, 1, 1, n));
        solid(p, geom, tint, at, [base, height, base], zero, finish);
    };
    const up = new T.Vector3(0, 1, 0);
    function rod(p, a, b, radius, tint, finish = 0, segments = 8) {
        const direction = v(b).sub(v(a));
        const length = direction.length();
        if (length < 1e-6) return;
        const center = v(a).addScaledVector(direction, .5).toArray();
        const q = new T.Quaternion().setFromUnitVectors(up, direction.normalize());
        const geom = cached('stem' + segments, () => new T.CylinderGeometry(1, 1, 1, segments));
        solid(p, geom, tint, center, [radius, length, radius], q, finish);
    }
    function tube(p, points, radius, tint, finish = 0, steps = 16, closed = false, sides = 6) {
        const curve = new T.CatmullRomCurve3(points.map(v), closed);
        solid(p, new T.TubeGeometry(curve, steps, radius, sides, closed), tint, zero, one, zero, finish);
    }
    function ring(p, at, radius, width, tint, finish = 0, horizontal = true, n = 32) {
        const geom = cached('ring' + n + '/' + (width / radius),
            () => new T.TorusGeometry(1, width / radius, n < 32 ? 4 : 6, n));
        solid(p, geom, tint, at, [radius, radius, radius], horizontal ? [-Math.PI / 2, 0, 0] : zero, finish);
    }
    function lathe(p, at, profile, tint, finish = 0, n = 24) {
        const geom = cached('vase' + n + JSON.stringify(profile),
            () => new T.LatheGeometry(profile.map(([r, y]) => new T.Vector2(r, y)), n));
        solid(p, geom, tint, at, one, zero, finish);
    }

    // 共享的叶片、枝条和花冠只上传一份顶点。零星构件则预乘局部变换合成一个网格。
    const white = new T.Color(1, 1, 1);
    function bake(records, name) {
        const length = records.reduce((sum, r) => sum + r.geometry.attributes.position.count, 0);
        const coordinates = new Float32Array(length * 3);
        const normals = new Float32Array(length * 3);
        const rgba = new Float32Array(length * 4);
        const indices = [];
        const normalMatrix = new T.Matrix3(), vertex = new T.Vector3();
        let offset = 0;
        for (const { geometry, matrix, tint, finish } of records) {
            const { position, normal, color: rgb } = geometry.attributes;
            normalMatrix.getNormalMatrix(matrix);
            for (let k = 0; k < position.count; ++k) {
                const index = offset + k;
                vertex.fromBufferAttribute(position, k).applyMatrix4(matrix).toArray(coordinates, index * 3);
                vertex.fromBufferAttribute(normal, k).applyNormalMatrix(normalMatrix).toArray(normals, index * 3);
                rgba[4 * index] = tint.r * (rgb?.getX(k) ?? 1);
                rgba[4 * index + 1] = tint.g * (rgb?.getY(k) ?? 1);
                rgba[4 * index + 2] = tint.b * (rgb?.getZ(k) ?? 1);
                rgba[4 * index + 3] = finish;
            }
            const idx = geometry.index;
            for (let k = 0; k < (idx?.count ?? position.count); ++k) indices.push(offset + (idx ? idx.getX(k) : k));
            offset += position.count;
        }
        const result = new T.BufferGeometry();
        result.name = name;
        result.setAttribute('position', new T.BufferAttribute(coordinates, 3));
        result.setAttribute('normal', new T.BufferAttribute(normals, 3));
        result.setAttribute('pigment', new T.BufferAttribute(rgba, 4));
        result.setIndex(indices);
        return result;
    }

    function flushSolids() {
        const rest = [];
        const glowing = [];
        const plants = new Map();
        for (const [geometry, variants] of drawables) {
            const kind = geometry.userData.plantKind;
            if (kind && !plants.has(kind)) plants.set(kind,lighting.plantMaterial(kind,solidVertex,output));
            for (const [finish, entries] of variants) {
                if (!kind && entries.length < 5) {
                    (finish > 1 ? glowing : rest).push(...entries);
                    continue;
                }
                const shared = bake([{ geometry, matrix: new T.Matrix4(), tint: white, finish }], geometry.type);
                // 这里使用未变换的原型。直接沿用局部坐标，不能用整个实例在房间里的位置采样。
                if (kind) shared.setAttribute('plantData',geometry.getAttribute('plantData'));
                const batch = new T.InstancedMesh(shared, plants.get(kind) ?? finishMaterial, entries.length);
                batch.name = geometry.name || 'GreenhouseInstances';
                batch.castShadow = batch.receiveShadow = finish <= 1;
                entries.forEach(({ matrix, tint }, index) => {
                    batch.setMatrixAt(index, matrix);
                    batch.setColorAt(index, tint);
                });
                batch.computeBoundingSphere();
                root.add(batch);
            }
        }
        if (rest.length) {
            const carvings = mesh(root, bake(rest, 'GreenhouseCarvings'), finishMaterial);
            carvings.name = 'GreenhouseCarvings';
            carvings.castShadow = true;
        }
        if (glowing.length) {
            const flame = mesh(root, bake(glowing, 'GreenhouseFlames'), finishMaterial);
            flame.name = 'GreenhouseFlames';
            flame.receiveShadow = false;
        }
        templates.clear();
        drawables.clear();
        pigments.clear();
    }

    // 把每盏灯光晕的中心和半径存入同一批面片，由顶点着色器始终朝向相机。
    const glow = (parent, at, radius, tint, power = 1) => {
        const center = parent.localToWorld(v(at));
        flares.push({ center, radius, tint: color(tint), power });
    };
    function flushLights() {
        if (!flares.length) return;
        const positions = [], uv = [], data = [], indices = [];
        for (const { center, radius, tint, power } of flares) {
            const i = positions.length / 3;
            for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
                positions.push(...center.toArray());
                data.push(tint.r * power, tint.g * power, tint.b * power, radius);
                uv.push(x, y);
            }
            indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
        }
        const geometry = new T.BufferGeometry();
        geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
        geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
        geometry.setAttribute('lightColor', new T.Float32BufferAttribute(data, 4));
        geometry.setIndex(indices);
        const material = shader(`
            vec4 paint(){
                float d = max(0.,1.-length(vUv));
                return vec4(vP * pow(d,2.75) * (.243+.33*pow(d,8.)), 1.);
            }`, {}, {
            depthResponse: 0, transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.FrontSide,
            vertexShader: `
                attribute vec4 lightColor;
                varying vec2 vUv;
                varying vec3 vP;
                uniform float unit;
                void main(){
                    vP = lightColor.rgb;
                    vUv = uv;
                    vec4 point = modelViewMatrix * vec4(position,1.);
                    point.xy += uv*lightColor.a*unit;
                    point.z += .27*lightColor.a*unit;
                    gl_Position = projectionMatrix*point;
                }`
        });
        const lights = mesh(root, geometry, material);
        lights.name = 'GreenhouseLampHalos';
        lights.renderOrder = 12;
        flares.length = 0;
    }
    const finish = () => {
        flushSolids();
        flushLights();
    };
    return { T, root, TAU, gallery, clock, glazing, random, group, mesh, texture, surface, shader,
        solid, box, orb, cylinder, rod, tube, ring, lathe, glow, finish };
}
