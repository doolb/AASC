import * as THREE from '../vendor/three.module.min.js';
import { createTextureLibrary } from './textures.mjs?v=20261125n';
import { createModelFactory } from './models.mjs?v=20261125n';

// 引导复用实际游戏模型，让玩家在进入关卡前认出新动物或机关。
export function createIntroPreview(container, subject) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5)); renderer.setSize(240, 160, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const textures = createTextureLibrary('low'), models = createModelFactory(textures);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1.5, 0.1, 50);
    camera.position.set(2.1, 1.8, 3.0); camera.lookAt(0, 0.45, 0);
    scene.add(new THREE.HemisphereLight('#fff9e6', '#8c9b6c', 2), new THREE.DirectionalLight('#ffffff', 2));
    const pig = { id: 1, kind: subject, length: 2, width: subject === 'elephant' ? 2 : 1, direction: 'east', unlockAfter: 3, bombCount: 3, timerSeconds: 120 };
    const actor = !['duck', 'cage'].includes(subject) ? models.createActor(pig) : null;
    const root = actor?.root || (subject === 'duck' ? models.createDuck() : models.createCage({ unlockAfter: 3, cells: [[0, 0], [1, 0]] }).group);
    scene.add(root); container.replaceChildren(renderer.domElement);
    let frameId, disposed = false;
    function frame(now) {
        if (disposed) return;
        frameId = requestAnimationFrame(frame);
        root.rotation.y = -0.45 + Math.sin(now * 0.0007) * 0.3;
        if (actor) models.updateActorAccessory(actor, pig, { exitCount: 0, remainingScissors: 2 }, now / 1000);
        renderer.render(scene, camera);
    }
    frameId = requestAnimationFrame(frame);
    return { dispose() { disposed = true; cancelAnimationFrame(frameId); models.dispose(); textures.dispose(); renderer.dispose(); renderer.forceContextLoss(); } };
}
