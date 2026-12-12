import { createHumanIK as createSharedIK } from '../../src/apps/web-mediacenter/ui/public/js/mmd-human-ik.mjs';
export { getJointCorrectionLimit, clampIKBoneRotation } from '../../src/apps/web-mediacenter/ui/public/js/mmd-human-ik.mjs';
import { retargetImagePose } from './web-human-pose-retarget.mjs';
import { fitImagePose2DAsync, needsImagePoseFit } from './web-human-pose-lift.mjs';

// 仅扩展测试页的图片重定向，拖动、关节、碰撞与后端切换均交给共享控制器。
export function createHumanIK({ getCamera, onChange = () => {}, ...options } = {}) {
    let imagePoseEpoch = 0;
    const controller = createSharedIK({ ...options, getCamera, onChange() { imagePoseEpoch++; onChange(); } });
    async function applyImagePose2D(pose, options, { rig, model }) {
        const epoch = ++imagePoseEpoch, camera = getCamera();
        camera.updateWorldMatrix(true, false); model.mesh.updateWorldMatrix(true, false);
        const matrixKey = () => [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, ...model.mesh.matrixWorld.elements].join(',');
        const reference = matrixKey();
        const isCurrent = () => {
            camera.updateWorldMatrix(true, false); model.mesh.updateWorldMatrix(true, false);
            return options.isCurrent?.() !== false && imagePoseEpoch === epoch && controller.poseBinding()?.rig === rig && getCamera() === camera && reference === matrixKey();
        };
        const fitted = await fitImagePose2DAsync(pose, rig, camera, { ...options, isCurrent });
        if (!isCurrent()) { const error = new Error('拟合期间模型、相机或控制已变化，请重试'); error.name = 'AbortError'; throw error; }
        const { targets, ...imagePoseFit } = fitted;
        return { ...controller.submitPoseTargets(targets), imagePoseFit };
    }
    function applyImagePose(pose, options = {}) {
        const binding = controller.poseBinding();
        if (!binding) throw new Error('请先启用身体物理模式');
        if (needsImagePoseFit(pose, options, binding.rig)) return applyImagePose2D(pose, options, binding);
        // 旧world接口保留同步兼容；无论哪个来源，全部计算通过后才提交目标。
        return controller.submitPoseTargets(retargetImagePose(pose, binding.rig, { camera: getCamera() }));
    }
    return { ...controller, applyImagePose };
}
