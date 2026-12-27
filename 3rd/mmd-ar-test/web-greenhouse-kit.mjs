// 花房的构件共用一套局部单位。静态构件在角色加载前合批，所有位置都相对花房根节点。
export function createGreenhouseKit(THREE, root, lighting, createPbr) {
    const T = THREE;
    const TAU = Math.PI * 2;
    // 侧窗、壁灯和地面反射都以同一开间为基准，移动立柱时保持窗影与灯座对齐。
    const gallery = Object.freeze({ halfWidth: 2.58, back: -5, bay: 1.9, panes: 4, yaw: .145 });
    const zero = [0, 0, 0], one = [1, 1, 1];
    const v = point => new T.Vector3(...point);
    const clock = { value: 0 };
    const { depthLighting, depthUniforms } = lighting;
    const pbr = createPbr(T,lighting,gallery);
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
        object.receiveShadow = material.isMeshStandardMaterial === true;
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

    // 只有窗外水景与屏幕对齐的灯光晕使用特效着色器。室内实体统一走 PBR 材质。
    function effect(source, uniforms = {}, options = {}) {
        const { depthResponse = 1, ...settings } = options;
        return new T.ShaderMaterial({
            side: T.DoubleSide,
            uniforms: { t: clock, ...depthUniforms, ...uniforms },
            vertexShader: `
                varying vec2 vUv;
                varying vec3 vEye;
                void main() {
                    vUv = uv;
                    vec4 view = modelViewMatrix * vec4(position,1.);
                    vEye = -view.xyz;
                    gl_Position = projectionMatrix * view;
                }`,
            fragmentShader: `
                uniform float t;
                ${depthLighting}
                varying vec2 vUv;
                ${depthResponse ? 'varying vec3 vEye;' : 'varying vec3 vP;'}
                ${source}
                void main() {
                    gl_FragColor = paint();
                    ${depthResponse ? `
                        vec3 litColor = gl_FragColor.rgb;
                        gl_FragColor.rgb = mix(litColor,greenhouseDepth(litColor,vEye.z,0.),${depthResponse.toFixed(3)});
                    ` : ''}
                    #include <tonemapping_fragment>
                    #include <colorspace_fragment>
                }`,
            ...settings
        });
    }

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
    const solid = (parent, geometry, tint, at = zero, size = one, rotation = zero, finish = 'matte') => {
        temp.position.fromArray(at);
        temp.scale.fromArray(size);
        if (rotation.isQuaternion) temp.quaternion.copy(rotation);
        else temp.rotation.fromArray(rotation);
        temp.updateMatrix();
        parent.updateWorldMatrix(true, false);
        const matrix = new T.Matrix4().multiplyMatrices(parent.matrixWorld, temp.matrix);
        if (!drawables.has(geometry)) drawables.set(geometry, new Map());
        const variants = drawables.get(geometry);
        const preset = pbr.finishes[finish];
        if (!preset) throw new Error('未知的花房表面 '+finish);
        const family = geometry.userData.plantKind || preset.family;
        if (!variants.has(family)) variants.set(family,[]);
        variants.get(family).push({ geometry, matrix, tint:color(tint), data:preset.data });
    };
    const box = (p, at, size, tint, finish = 'matte', rot = zero) =>
        solid(p, cached('box', () => new T.BoxGeometry()), tint, at, size, rot, finish);
    const orb = (p, at, size, tint, finish = 'matte', rot = zero) => {
        // 水珠、细小花瓣和五金件在近景里也只有数个像素，不必与大号灯罩共用细分数。
        const dimensions = typeof size === 'number' ? [size, size, size] : size;
        const geometry = Math.max(...dimensions) < .038
            ? cached('bead', () => new T.SphereGeometry(1, 7, 4))
            : cached('sphere', () => new T.SphereGeometry(1, 12, 8));
        solid(p, geometry, tint, at, dimensions, rot, finish);
    };
    const cylinder = (p, at, top, base, height, tint, finish = 'matte', n = 16) => {
        const slope = top / base;
        const geom = cached('cylinder' + n + '/' + slope, () => new T.CylinderGeometry(slope, 1, 1, n));
        solid(p, geom, tint, at, [base, height, base], zero, finish);
    };
    const up = new T.Vector3(0, 1, 0);
    function rod(p, a, b, radius, tint, finish = 'matte', segments = 8) {
        const direction = v(b).sub(v(a));
        const length = direction.length();
        if (length < 1e-6) return;
        const center = v(a).addScaledVector(direction, .5).toArray();
        const q = new T.Quaternion().setFromUnitVectors(up, direction.normalize());
        const geom = cached('stem' + segments, () => new T.CylinderGeometry(1, 1, 1, segments));
        solid(p, geom, tint, center, [radius, length, radius], q, finish);
    }
    function tube(p, points, radius, tint, finish = 'matte', steps = 16, closed = false, sides = 6) {
        const curve = new T.CatmullRomCurve3(points.map(v), closed);
        solid(p, new T.TubeGeometry(curve, steps, radius, sides, closed), tint, zero, one, zero, finish);
    }
    function ring(p, at, radius, width, tint, finish = 'matte', horizontal = true, n = 32) {
        const geom = cached('ring' + n + '/' + (width / radius),
            () => new T.TorusGeometry(1, width / radius, n < 32 ? 4 : 6, n));
        solid(p, geom, tint, at, [radius, radius, radius], horizontal ? [-Math.PI / 2, 0, 0] : zero, finish);
    }
    function lathe(p, at, profile, tint, finish = 'matte', n = 24) {
        const geom = cached('vase' + n + JSON.stringify(profile),
            () => new T.LatheGeometry(profile.map(([r, y]) => new T.Vector2(r, y)), n));
        solid(p, geom, tint, at, one, zero, finish);
    }

    // 共享的叶片、枝条和花冠只上传一份顶点。零星构件则预乘局部变换合成一个网格。
    function bake(records, name, keepUv) {
        const length = records.reduce((sum, r) => sum + r.geometry.attributes.position.count, 0);
        const coordinates = new Float32Array(length * 3);
        const normals = new Float32Array(length * 3);
        const colors = new Float32Array(length * 3);
        // 木料按原型 UV 采样，让纹理顺着桌腿弯曲。没有用到 UV 的合批无需额外顶点缓冲。
        const uv = keepUv ? new Float32Array(length * 2) : null;
        const surfaceData = new Uint8Array(length * 3);
        const indices = [];
        const normalMatrix = new T.Matrix3(), vertex = new T.Vector3();
        let offset = 0;
        for (const { geometry, matrix, tint, data } of records) {
            const { position, normal, color: rgb } = geometry.attributes;
            if (uv) uv.set(geometry.attributes.uv.array,offset*2);
            normalMatrix.getNormalMatrix(matrix);
            for (let k = 0; k < position.count; ++k) {
                const index = offset + k;
                vertex.fromBufferAttribute(position, k).applyMatrix4(matrix).toArray(coordinates, index * 3);
                vertex.fromBufferAttribute(normal, k).applyNormalMatrix(normalMatrix).toArray(normals, index * 3);
                colors[3 * index] = tint.r * (rgb?.getX(k) ?? 1);
                colors[3 * index + 1] = tint.g * (rgb?.getY(k) ?? 1);
                colors[3 * index + 2] = tint.b * (rgb?.getZ(k) ?? 1);
                surfaceData.set(data,3 * index);
            }
            const idx = geometry.index;
            for (let k = 0; k < (idx?.count ?? position.count); ++k) indices.push(offset + (idx ? idx.getX(k) : k));
            offset += position.count;
        }
        const result = new T.BufferGeometry();
        result.name = name;
        result.setAttribute('position', new T.BufferAttribute(coordinates, 3));
        result.setAttribute('normal', new T.BufferAttribute(normals, 3));
        result.setAttribute('color', new T.BufferAttribute(colors,3));
        if (uv) result.setAttribute('uv',new T.BufferAttribute(uv,2));
        result.setAttribute('surfaceData',new T.BufferAttribute(surfaceData,3,true));
        result.setIndex(indices);
        return result;
    }

    // 一种原型可能同时用于黄铜、木料和布饰。仅当深度、透明或着色程序不同时才拆分批次。
    // 每个表面用三个归一化字节保留金属度、粗糙度与细节量，避免把实例的颜色重复乘到顶点上。
    function setShadows(object,family) {
        object.castShadow = family!=='glow' && family!=='crystal';
        object.receiveShadow = family!=='glow';
    }
    function flushSolids() {
        const merged = new Map();
        const names = { solid:'GreenhouseCarvings', glow:'GreenhouseFlames',
            cloth:'GreenhouseTextiles', wood:'GreenhouseWoodwork', crystal:'GreenhouseCutGlass' };
        for (const [geometry, variants] of drawables) {
            const kind = geometry.userData.plantKind;
            for (const [family, entries] of variants) {
                // 少量灯芯和灯罩都不投影，把不同原型合并为一个发光网格，避免按灯具拆批。
                if (!kind && (entries.length < 5 || family==='glow')) {
                    if (!merged.has(family)) merged.set(family,[]);
                    merged.get(family).push(...entries);
                    continue;
                }
                // 花叶直接复用原型、局部纹理与顶点颜料。不同材质类的实例使用独立的参数缓冲。
                const shared = variants.size===1 ? geometry : geometry.clone();
                if (!shared.hasAttribute('color')) {
                    const colors = new Uint8Array(shared.attributes.position.count*3).fill(255);
                    shared.setAttribute('color',new T.BufferAttribute(colors,3,true));
                }
                if (!kind) {
                    const data = new Uint8Array(entries.length*3);
                    entries.forEach((entry,i)=>data.set(entry.data,i*3));
                    shared.setAttribute('surfaceData',new T.InstancedBufferAttribute(data,3,true));
                }
                const batch = new T.InstancedMesh(shared,pbr.batch(family),entries.length);
                batch.name = geometry.name || 'GreenhouseInstances';
                // 花叶是有实际轮廓的不透明曲面，透光由着色器计算。先写它们的深度，
                // 让显卡跳过后方被挡住的地面和彩窗，保持 PMX、背景和透明物件的原有顺序。
                if (kind) batch.renderOrder = -1;
                setShadows(batch,family);
                entries.forEach(({ matrix, tint }, index) => {
                    batch.setMatrixAt(index, matrix);
                    batch.setColorAt(index, tint);
                });
                batch.computeBoundingSphere();
                root.add(batch);
            }
        }
        for (const [family,entries] of merged) {
            const name = names[family];
            const object = mesh(root,bake(entries,name,family==='wood'),pbr.batch(family));
            object.name = name;
            setShadows(object,family);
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
        const material = effect(`
            vec4 paint(){
                float d = max(0.,1.-length(vUv));
                // 外圈保持轻柔暖金溢光、不遮糊灯架与烛体轮廓，中心保留明亮暖白火芯。
                float halo = pow(d,2.4) * .175;
                float core = pow(d,7.2) * .44;
                vec3 glowColor = vP * halo + mix(vP, vec3(1.,.93,.78), .32) * core;
                return vec4(glowColor, 1.);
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
    return { T, root, TAU, gallery, clock, pbr, random, group, mesh, texture, surface, effect,
        solid, box, orb, cylinder, rod, tube, ring, lathe, glow, finish };
}
