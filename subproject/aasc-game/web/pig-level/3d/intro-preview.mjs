import * as THREE from '../vendor/three.module.min.js';
import { createTextureLibrary } from './textures.mjs?v=20261126c';
import { createModelFactory } from './models.mjs?v=20261225d';

// 普通羊以脸和双角为主。剪刀平放在背上，需要更高的视点，绳圈和弹簧则要露出侧面。
const SHEEP_PREVIEWS = {
    normal: { height: 1.08, yaw: 0.31 },
    scissors: { height: 2.4, yaw: 0.28 },
    rope: { height: 1.38, yaw: 0.23 },
    spring: { height: 1.38, yaw: 0.23 }
};

// 引导复用实际游戏模型，让玩家在进入关卡前认出新动物或机关。
export function createIntroPreview(container, subject) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5)); renderer.setSize(240, 160, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const textures = createTextureLibrary('low'), models = createModelFactory(textures);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1.5, 0.1, 50);
    const sheep = SHEEP_PREVIEWS[subject];
    const light = new THREE.DirectionalLight('#ffffff', 2);
    if (sheep) {
        // 卡通羊毛使用自己的主光，场景里的方向光只负责剪刀和绳圈等配件。
        // 这里的模型工厂只属于当前卡片，调整光线不会改变棋盘的时间和天气。
        camera.position.set(1.5, sheep.height, 2.25);
        camera.lookAt(0, 0.33, 0.14);
        light.position.set(0.85, 0.92, 1);
        models.setLightState({ sunDir: light.position, directTint: new THREE.Color('#daeeff') });
    } else {
        camera.position.set(2.1, 1.8, 3.0);
        camera.lookAt(0, 0.45, 0);
    }
    scene.add(new THREE.HemisphereLight('#fff9e6', '#8c9b6c', 2), light);
    const pig = { id: 1, kind: subject, length: 2, width: subject === 'elephant' ? 2 : 1, direction: 'east', unlockAfter: 3, bombCount: 3, timerSeconds: 120 };
    const actor = !['duck', 'cage'].includes(subject) ? models.createActor(pig) : null;
    const root = actor?.root || (subject === 'duck' ? models.createDuck() : models.createCage({ unlockAfter: 3, cells: [[0, 0], [1, 0]] }).group);
    scene.add(root); container.replaceChildren(renderer.domElement);
    let frameId, startedAt, disposed = false;
    function frame(now) {
        if (disposed) return;
        frameId = requestAnimationFrame(frame);
        // 以卡片首帧计时，保证首次展示能看到羊角，不受进入关卡前等待时间影响。
        startedAt ??= now;
        root.rotation.y = sheep ? sheep.yaw + Math.sin((now - startedAt) * 0.0007) * 0.14
            : -0.45 + Math.sin(now * 0.0007) * 0.3;
        if (actor) models.updateActorAccessory(actor, pig, { exitCount: 0, remainingScissors: 2 }, now / 1000);
        renderer.render(scene, camera);
    }
    frameId = requestAnimationFrame(frame);
    return { dispose() { disposed = true; cancelAnimationFrame(frameId); models.dispose(); textures.dispose(); renderer.dispose(); renderer.forceContextLoss(); } };
}
