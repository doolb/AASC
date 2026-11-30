// 将一关的 GPU 资源收在独立对象组中：候选图准备失败不破坏当前图，成功后可整组释放。
import * as THREE from '../vendor/three.module.min.js';
import { createModelFactory, gridToWorldCenter } from './models.mjs?v=20261127a';
import { createScenery } from './scenery.mjs?v=20261126c';
import { createGrass } from './grass.mjs?v=20261126c';
import { createParticles } from './particles.mjs?v=20261127b';

export function createLevelScene(level, textures, tier, software) {
    const root = new THREE.Group(), resources = [];
    function dispose() {
        // 共享纹理与环境由主视图持有；这里只释放本关创建的资源，不能遍历并销毁纹理库。
        root.removeFromParent();
        for (const resource of resources.reverse()) resource.dispose();
        resources.length = 0;
        root.clear();
    }
    try {
        const scenery = createScenery(root, textures, level, tier); resources.push(scenery);
        const grass = createGrass(root, textures, level, tier, software); resources.push(grass);
        scenery.setInteractTexture(grass.getInteractTexture());
        const models = createModelFactory(textures); resources.push(models);
        const particles = createParticles(root, textures, tier); resources.push(particles);
        const markers = models.createMarkers();
        root.add(markers.ring, markers.arrowGroup, markers.crossGroup, markers.handSprite);
        const cages = (level.cages || []).map(def => {
            const obj = models.createCage(def);
            gridToWorldCenter(def.cells, level.columns, level.rows, obj.group.position);
            root.add(obj.group);
            return { def, obj, unlocked: false };
        });
        return { root, scenery, grass, models, particles, markers, cages, dispose };
    } catch (error) { dispose(); throw error; }
}
