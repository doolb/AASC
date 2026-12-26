// 独立页用人物枢轴作为平移基准。MMD 的中心骨还可能随 VMD 移动，
// 因此只把它相对枢轴的水平位移加回来，避免跳步、发梢或手势造成镜头抖动。
export function createGreenhouseFollow(T, room, hall, gallery, cutaway) {
    const origin = new T.Vector3();
    const startBone = new T.Vector3();
    const motion = new T.Vector3();
    const desired = new T.Vector3();
    const displacement = new T.Vector3();
    const fogOrigin = new T.Vector3();
    const delta = new T.Vector3();
    const pose = { target: new T.Vector3(), pitch: 0 };
    let pivot = null;
    let center = null;

    function bind(model, mesh) {
        if (pivot === model) return;
        pivot = model;
        motion.set(0,0,0);
        displacement.set(0,0,0);
        const bones = mesh?.skeleton?.bones || [];
        center = bones.find(bone => /^(センター|中心|center)$/iu.test(bone.name))
            || bones.find(bone => /^(全ての親|全亲|root)$/iu.test(bone.name)) || null;
        if (!pivot) return;
        pivot.getWorldPosition(origin);
        if (center) center.getWorldPosition(startBone).sub(origin);
    }

    function advance(seconds) {
        if (!pivot) return;
        pivot.getWorldPosition(displacement);
        if (center) {
            center.getWorldPosition(desired).sub(displacement).sub(startBone);
            desired.y = 0;
            // 使用帧间隔做指数缓动，手动挪动整个角色时仍然立即平移相机。
            const alpha = 1-Math.exp(-9*T.MathUtils.clamp(seconds,0,.1));
            motion.lerp(desired,alpha);
        }
        displacement.sub(origin).add(motion);
    }

    function resolve(view, yaw, pitch, zoom) {
        const distance = view.distance/zoom;
        const height = view.center.y;
        const unit = room.scale.x;
        // 初始横向偏移沿镜头右轴旋转。拉近时逐步缩小，避免近景把人物推到画外。
        const shoulder = view.center.x/Math.max(1,zoom);
        pose.target.set(shoulder*Math.cos(yaw),height,-shoulder*Math.sin(yaw)).add(displacement);
        const low = Math.asin(T.MathUtils.clamp((.16*unit-pose.target.y)/distance,-1,1));
        const high = Math.asin(T.MathUtils.clamp((3.03*unit-pose.target.y)/distance,-1,1));
        pose.pitch = T.MathUtils.clamp(pitch,low,high);
        return pose;
    }

    // 右键拖动沿当前机位的右轴和水平前后轴移人，地面高度和 PMX 根节点比例不变。
    function groundDelta(dx,dy,camera,distance,viewportHeight,yaw) {
        if (![dx,dy,distance,viewportHeight,yaw].every(Number.isFinite)
            || distance <= 0 || viewportHeight <= 0) return null;
        const worldPerPixel = 2*distance*Math.tan(camera.fov*Math.PI/360)/viewportHeight;
        const cos = Math.cos(yaw), sin = Math.sin(yaw);
        return delta.set(dx*cos+dy*sin,0,dy*cos-dx*sin).multiplyScalar(worldPerPixel);
    }

    function setCutaway(camera,active) {
        fogOrigin.copy(active ? displacement : room.position);
        cutaway.update(active && room.visible, camera, fogOrigin, room, hall, gallery);
    }
    return { bind, advance, resolve, groundDelta, setCutaway, fogOrigin };
}

// 合批前给窗框、花丛与家具分配编号。合批后每帧只需判定几十组物件，
// 不拆分实例缓冲。颜色顶点着色器使用同一张表，阴影深度材质仍绘制完整物件。
export function createGreenhouseCutaway(T) {
    const hidden = new Float32Array(64);
    const parts = [null]; // 0 号为不会挡住视线的地砖、矮物件及其他常驻部件。
    const roofs = [];
    let current = 0;
    const inHall = new T.Vector3(), start = new T.Vector3(), ray = new T.Vector3();
    function register(part, draw) {
        if (parts.length >= hidden.length) throw new Error('花房遮挡分组超出着色器容量');
        const previous = current;
        current = parts.push(part)-1;
        try { draw(); }
        finally { current = previous; }
    }
    function update(active, camera, origin, room, hall, gallery) {
        if (!active) {
            hidden.fill(0);
            for (const roof of roofs) roof.visible = true;
            return;
        }
        hall.worldToLocal(inHall.copy(camera.position));
        room.worldToLocal(start.copy(origin));
        room.worldToLocal(ray.copy(camera.position)).sub(start);
        const length = Math.hypot(ray.x,ray.z);
        ray.multiplyScalar(1/Math.max(length,1e-6));
        for (let i=1; i<parts.length; ++i) {
            const part = parts[i];
            if (part.wall !== undefined) {
                // 侧窗及后窗本身为单面，靠镜头一侧的实体装饰和壁灯也应随窗墙一起退让。
                hidden[i] = part.wall === 0 ? inHall.z < gallery.back+.08
                    : part.wall*inHall.x > gallery.halfWidth-.08;
                // 玻璃顶使用原生透光材质且不投影，直接同步可见性。拱肋仍保留在阴影通道。
                if (part.roof) part.roof.visible = !hidden[i];
                continue;
            }
            const dx = part.x-start.x, dz = part.z-start.z;
            const along = dx*ray.x+dz*ray.z;
            const across = Math.abs(dx*ray.z-dz*ray.x);
            // 半径包含视线两侧的余量。留出少量滞回，防止待机动作反复跨越边界。
            const r = part.radius + (hidden[i] ? .055 : 0);
            hidden[i] = along > 0 && along < length+r && across < r;
        }
    }
    return {
        get id() { return current; },
        wall(wall,draw,roof) {
            if (roof) roofs.push(roof);
            register({ wall,roof },draw);
        },
        obstacle: (x,z,radius,draw) => register({ x,z,radius },draw),
        uniforms: { hiddenParts:{ value:hidden } },
        vertex: `attribute float partId;
            uniform float hiddenParts[${hidden.length}];
            void hideObstruction() {
                if (hiddenParts[int(partId)] > .5) gl_Position = vec4(2.,2.,2.,1.);
            }`,
        update
    };
}
