// 独立页用人物枢轴作为平移基准。MMD 的中心骨还可能随 VMD 移动，
// 因此只把它相对枢轴的水平位移加回来，避免跳步、发梢或手势造成镜头抖动。
export function createGreenhouseFollow(T, room) {
    const origin = new T.Vector3();
    const startBone = new T.Vector3();
    const motion = new T.Vector3();
    const desired = new T.Vector3();
    const displacement = new T.Vector3();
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

    // 雾距和光照层次共用人物脚下的平移量。外部镜头接管时改用花房原点。
    const focusOrigin = followsActor => followsActor ? displacement : room.position;
    return { bind, advance, resolve, groundDelta, focusOrigin };
}
