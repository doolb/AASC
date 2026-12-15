import { Bone, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { normalizeWindSettings, windFlowDirection, createWindState, advanceWindState } from './mmd-physics-wind.mjs';
import { normalizeWebStabilityReference } from './mmd-physics-rate.mjs';

// 相对本模块文件解析，不依赖页面地址是否带结尾斜杠
const WASM_SIMD_URL = new URL('./vendor/wasm-pgs/ammo-pgs-simd.wasm?v=6', import.meta.url).href;
const WASM_SCALAR_URL = new URL('./vendor/wasm-pgs/ammo-pgs-scalar.wasm?v=6', import.meta.url).href;
// Standard minimal WASM v128.const probe (supported in Chrome 91+, Safari 16.4+, Firefox 89+)
const WASM_SIMD_PROBE = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123,
    3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11
]);
let compiledModulePromise = null;
let compiledModule = null;
let activeWasmBackend = 'simd';

export function isWasmPgsReady() { return compiledModule !== null; }
export function getWasmPgsBackend() { return activeWasmBackend; }

export async function ensureWasmPgsPhysics() {
    if (compiledModule) return compiledModule;
    if (!compiledModulePromise) {
        const supportsSimd = typeof WebAssembly === 'object'
            && typeof WebAssembly.validate === 'function'
            && WebAssembly.validate(WASM_SIMD_PROBE);
        activeWasmBackend = supportsSimd ? 'simd' : 'scalar';
        const url = supportsSimd ? WASM_SIMD_URL : WASM_SCALAR_URL;
        compiledModulePromise = fetch(url)
            .then((res) => {
                if (!res.ok) throw new Error(`加载 WASM PGS 物理内核失败 (${res.status})`);
                return res.arrayBuffer();
            })
            .then((bytes) => WebAssembly.compile(bytes))
            .then((mod) => {
                compiledModule = mod;
                return mod;
            })
            .catch((err) => {
                compiledModulePromise = null;
                throw err;
            });
    }
    return compiledModulePromise;
}

const readVector = (v) => new Vector3(v[0], v[1], v[2]);
const readRotation = (v) => new Quaternion().setFromEuler(new Euler(v[0], v[1], v[2]));

function computeBodyInertia(params) {
    const m = params.weight > 0 ? params.weight : 1;
    const w = Math.max(params.width, 0.01);
    const h = Math.max(params.height, 0.01);
    const d = Math.max(params.depth, 0.01);
    let ix, iy, iz;
    if (params.shapeType === 0) {
        ix = iy = iz = 0.4 * m * w * w;
    } else if (params.shapeType === 2) {
        const cyl = m * (0.25 * w * w + (h * h) / 12);
        ix = iz = cyl; iy = 0.5 * m * w * w;
    } else {
        const sx = 2 * w, sy = 2 * h, sz = 2 * d;
        ix = (m * (sy * sy + sz * sz)) / 12;
        iy = (m * (sx * sx + sz * sz)) / 12;
        iz = (m * (sx * sx + sy * sy)) / 12;
    }
    const minI = Math.max(1e-4, m * 0.002);
    return [1 / Math.max(ix, minI), 1 / Math.max(iy, minI), 1 / Math.max(iz, minI)];
}

export class WasmPgsPmxPhysics {
    constructor(mesh, bodyParams, jointParams = [], options = {}) {
        if (!compiledModule) {
            throw new Error('WASM SIMD 物理内核尚未初始化，请先调用 ensureWasmPgsPhysics()');
        }
        this.mode = options.mode === 'xpbd' ? 'xpbd' : 'pgs';
        this.engine = this.mode === 'xpbd' ? 'xpbd' : 'wasm-pgs';
        this.mesh = mesh;
        this.unitStep = options.unitStep ?? 1 / 90;
        this.maxStepNum = Math.min(options.maxStepNum ?? 3, 4);
        this.stabilityReferenceHz = normalizeWebStabilityReference(options.stabilityReferenceHz);
        this.gravity = new Vector3(0, -98, 0);
        if (options.gravity) this.gravity.copy(options.gravity);
        this.pgsIters = 10;

        this.disposed = false;
        this.onDiagnosticSubstep = null;
        this.windSettings = normalizeWindSettings();
        this.windState = createWindState();
        this.windDirection = windFlowDirection(this.windSettings);
        this.windSceneRotation = new Quaternion();
        this.windVector = new Vector3();

        this.frameMs = 0;
        this.frameSubsteps = 0;
        this.updateSequence = 0;
        this.physicsRemainder = 0;
        this.simTime = 0;

        this.position = new Vector3();
        this.scale = new Vector3();
        this.rotation = new Quaternion();
        this.bonePosition = new Vector3();
        this.boneRotation = new Quaternion();
        this.unitScale = new Vector3(1, 1, 1);
        this.frameRotation = new Quaternion();
        this.matrix = new Matrix4();
        this.invParentMatrix = new Matrix4();
        this.physicsTransform = new Matrix4();
        this.pausedTransform = new Matrix4();
        this.pausedRotation = new Quaternion();
        this.lever = new Vector3();

        this.wasm = new WebAssembly.Instance(compiledModule);
        const e = this.wasm.exports;
        const mem = e.memory.buffer;
        const nb = bodyParams.length;
        const nj = jointParams.length;

        this.wPos = new Float32Array(mem, e.ptr_pos(), nb * 4);
        this.wQuat = new Float32Array(mem, e.ptr_quat(), nb * 4);
        this.wVel = new Float32Array(mem, e.ptr_vel(), nb * 4);
        this.wAng = new Float32Array(mem, e.ptr_ang(), nb * 4);
        this.wShape = new Float32Array(mem, e.ptr_shape(), nb * 4);
        this.wInvI = new Float32Array(mem, e.ptr_invI(), nb * 4);
        this.wMeta = new Int32Array(mem, e.ptr_meta(), nb * 4);
        this.wFric = new Float32Array(mem, e.ptr_fric(), nb);
        this.wAnchorPrevPos = new Float32Array(mem, e.ptr_anchorPrevPos(), nb * 4);
        this.wAnchorCurrPos = new Float32Array(mem, e.ptr_anchorCurrPos(), nb * 4);
        this.wAnchorPrevQuat = new Float32Array(mem, e.ptr_anchorPrevQuat(), nb * 4);
        this.wAnchorCurrQuat = new Float32Array(mem, e.ptr_anchorCurrQuat(), nb * 4);

        this.wJIds = new Int32Array(mem, e.ptr_jIds(), nj * 2);
        this.wJLocA = new Float32Array(mem, e.ptr_jLocA(), nj * 4);
        this.wJLocB = new Float32Array(mem, e.ptr_jLocB(), nj * 4);
        this.wJQA = new Float32Array(mem, e.ptr_jQA(), nj * 4);
        this.wJQB = new Float32Array(mem, e.ptr_jQB(), nj * 4);
        this.wJLinLo = new Float32Array(mem, e.ptr_jLinLo(), nj * 4);
        this.wJLinHi = new Float32Array(mem, e.ptr_jLinHi(), nj * 4);
        this.wJAngLo = new Float32Array(mem, e.ptr_jAngLo(), nj * 4);
        this.wJAngHi = new Float32Array(mem, e.ptr_jAngHi(), nj * 4);
        this.wJSprLin = new Float32Array(mem, e.ptr_jSprLin(), nj * 4);
        this.wJSprAng = new Float32Array(mem, e.ptr_jSprAng(), nj * 4);

        this.bodies = [];
        this.constraints = jointParams;
        this.anchorIndices = [];
        this.dynamicBoneIndices = [];

        const parent = mesh.parent;
        const savedPos = mesh.position.clone();
        const savedRot = mesh.quaternion.clone();
        const savedScale = mesh.scale.clone();

        try {
            mesh.parent = null;
            mesh.position.set(0, 0, 0);
            mesh.quaternion.identity();
            mesh.scale.set(1, 1, 1);
            mesh.updateMatrixWorld(true);

            for (let i = 0; i < nb; i++) {
                const p = bodyParams[i];
                const bone = p.boneIndex === -1 ? new Bone() : mesh.skeleton.bones[p.boneIndex];
                const localPos = readVector(p.position);
                const localRot = readRotation(p.rotation);
                const offset = new Matrix4().compose(localPos, localRot, this.unitScale);
                const inverseOffset = offset.clone().invert();
                const initPos = bone.getWorldPosition(new Vector3()).add(localPos);
                const initQuat = localRot.clone();
                const i4 = i * 4;
                const invM = p.type === 1 && p.weight > 0 ? 1 / p.weight : 0;
                const [iix, iiy, iiz] = p.type === 0 ? [0, 0, 0] : computeBodyInertia(p);
                const boundR = p.shapeType === 0 ? p.width
                    : p.shapeType === 2 ? (p.width + p.height * 0.5)
                    : Math.hypot(p.width, p.height, p.depth);

                const linDampRate = -Math.log(Math.max(1e-4, 1 - Math.min(0.9999, Math.max(0, p.positionDamping || 0))));
                const angDampRate = -Math.log(Math.max(1e-4, 1 - Math.min(0.9999, Math.max(0, p.rotationDamping || 0))));
                this.wPos[i4] = initPos.x; this.wPos[i4 + 1] = initPos.y; this.wPos[i4 + 2] = initPos.z; this.wPos[i4 + 3] = invM;
                this.wQuat[i4] = initQuat.x; this.wQuat[i4 + 1] = initQuat.y; this.wQuat[i4 + 2] = initQuat.z; this.wQuat[i4 + 3] = initQuat.w;
                this.wVel[i4] = 0; this.wVel[i4 + 1] = 0; this.wVel[i4 + 2] = 0; this.wVel[i4 + 3] = linDampRate;
                this.wAng[i4] = 0; this.wAng[i4 + 1] = 0; this.wAng[i4 + 2] = 0; this.wAng[i4 + 3] = angDampRate;
                this.wShape[i4] = p.width; this.wShape[i4 + 1] = p.height; this.wShape[i4 + 2] = p.depth; this.wShape[i4 + 3] = boundR;
                this.wInvI[i4] = iix; this.wInvI[i4 + 1] = iiy; this.wInvI[i4 + 2] = iiz; this.wInvI[i4 + 3] = p.restitution || 0;
                this.wMeta[i4] = p.type; this.wMeta[i4 + 1] = p.shapeType;
                this.wMeta[i4 + 2] = 1 << (p.groupIndex & 15);
                this.wMeta[i4 + 3] = p.groupTarget & 0xffff;
                this.wFric[i] = Math.max(0, p.friction || 0);

                const bodyEntry = {
                    index: i,
                    params: p,
                    bone,
                    offset,
                    inverseOffset,
                    position: initPos,
                    quaternion: initQuat,
                    dynamic: p.type !== 0,
                    positionDriven: p.type === 2 && p.boneIndex !== -1
                };
                this.bodies.push(bodyEntry);
                if ((p.type === 0 && p.boneIndex !== -1) || bodyEntry.positionDriven) {
                    this.anchorIndices.push(i);
                }
                if (p.type !== 0 && p.boneIndex !== -1) {
                    this.dynamicBoneIndices.push(i);
                }
            }

            const tmpInvQA = new Quaternion();
            const tmpInvQB = new Quaternion();
            const tmpV = new Vector3();
            const tmpJQ = new Quaternion();
            let validJoints = 0;
            for (let j = 0; j < nj; j++) {
                const jp = jointParams[j];
                const ia = jp.rigidBodyIndex1;
                const ib = jp.rigidBodyIndex2;
                if (ia < 0 || ib < 0 || ia >= nb || ib >= nb) continue;
                const bA = this.bodies[ia];
                const bB = this.bodies[ib];
                const jPos = readVector(jp.position);
                const jQuat = readRotation(jp.rotation);

                tmpInvQA.copy(bA.quaternion).invert();
                tmpInvQB.copy(bB.quaternion).invert();

                const j4 = validJoints * 4;
                this.wJIds[validJoints * 2] = ia;
                this.wJIds[validJoints * 2 + 1] = ib;

                tmpV.copy(jPos).sub(bA.position).applyQuaternion(tmpInvQA);
                this.wJLocA[j4] = tmpV.x; this.wJLocA[j4 + 1] = tmpV.y; this.wJLocA[j4 + 2] = tmpV.z;
                tmpV.copy(jPos).sub(bB.position).applyQuaternion(tmpInvQB);
                this.wJLocB[j4] = tmpV.x; this.wJLocB[j4 + 1] = tmpV.y; this.wJLocB[j4 + 2] = tmpV.z;

                tmpJQ.copy(tmpInvQA).multiply(jQuat).normalize();
                this.wJQA[j4] = tmpJQ.x; this.wJQA[j4 + 1] = tmpJQ.y; this.wJQA[j4 + 2] = tmpJQ.z; this.wJQA[j4 + 3] = tmpJQ.w;
                tmpJQ.copy(tmpInvQB).multiply(jQuat).normalize();
                this.wJQB[j4] = tmpJQ.x; this.wJQB[j4 + 1] = tmpJQ.y; this.wJQB[j4 + 2] = tmpJQ.z; this.wJQB[j4 + 3] = tmpJQ.w;

                const l1 = jp.translationLimitation1, l2 = jp.translationLimitation2;
                const a1 = jp.rotationLimitation1, a2 = jp.rotationLimitation2;
                const sl = jp.springPosition, sa = jp.springRotation;
                for (let ax = 0; ax < 3; ax++) {
                    this.wJLinLo[j4 + ax] = Math.min(l1[ax], l2[ax]);
                    this.wJLinHi[j4 + ax] = Math.max(l1[ax], l2[ax]);
                    this.wJAngLo[j4 + ax] = Math.min(a1[ax], a2[ax]);
                    this.wJAngHi[j4 + ax] = Math.max(a1[ax], a2[ax]);
                    this.wJSprLin[j4 + ax] = Math.max(0, sl[ax]);
                    this.wJSprAng[j4 + ax] = Math.max(0, sa[ax]);
                }
                validJoints++;
            }

            if (e.init_world(nb, validJoints) < 0) {
                throw new Error(`模型刚体(${nb})或关节(${validJoints})超出 WASM SIMD 容量上限`);
            }
        } finally {
            mesh.parent = parent;
            mesh.position.copy(savedPos);
            mesh.quaternion.copy(savedRot);
            mesh.scale.copy(savedScale);
            mesh.updateMatrixWorld(true);
        }

        this.reset();
    }

    _withPhysicsSpace(action) {
        const mesh = this.mesh;
        mesh.updateWorldMatrix(true, true);
        mesh.matrixWorld.decompose(this.position, this.rotation, this.scale);
        const nonUnit = Math.abs(this.scale.x - 1) > 0.001 || Math.abs(this.scale.y - 1) > 0.001 || Math.abs(this.scale.z - 1) > 0.001;
        const parent = mesh.parent;
        this.scale.copy(mesh.scale);
        try {
            if (nonUnit) { mesh.parent = null; mesh.scale.set(1, 1, 1); mesh.updateMatrixWorld(true); }
            action();
            this.physicsTransform.copy(mesh.matrixWorld);
        } finally {
            if (nonUnit) { mesh.parent = parent; mesh.scale.copy(this.scale); mesh.updateMatrixWorld(true); }
        }
    }

    _bonePose(body, pos, quat) {
        body.bone.updateWorldMatrix(true, false);
        body.bone.matrixWorld.decompose(this.bonePosition, this.boneRotation, this.position);
        this.matrix.compose(this.bonePosition, this.boneRotation, this.unitScale).multiply(body.offset);
        this.matrix.decompose(pos, quat, this.position);
    }

    reset() {
        if (this.disposed) return this;
        this._withPhysicsSpace(() => {
            for (let i = 0; i < this.bodies.length; i++) {
                const body = this.bodies[i];
                const i4 = i * 4;
                this._bonePose(body, body.position, body.quaternion);
                this.wPos[i4] = body.position.x; this.wPos[i4 + 1] = body.position.y; this.wPos[i4 + 2] = body.position.z;
                this.wQuat[i4] = body.quaternion.x; this.wQuat[i4 + 1] = body.quaternion.y; this.wQuat[i4 + 2] = body.quaternion.z; this.wQuat[i4 + 3] = body.quaternion.w;
                this.wVel[i4] = 0; this.wVel[i4 + 1] = 0; this.wVel[i4 + 2] = 0;
                this.wAng[i4] = 0; this.wAng[i4 + 1] = 0; this.wAng[i4 + 2] = 0;
                this.wAnchorPrevPos[i4] = body.position.x; this.wAnchorPrevPos[i4 + 1] = body.position.y; this.wAnchorPrevPos[i4 + 2] = body.position.z;
                this.wAnchorCurrPos[i4] = body.position.x; this.wAnchorCurrPos[i4 + 1] = body.position.y; this.wAnchorCurrPos[i4 + 2] = body.position.z;
                this.wAnchorPrevQuat[i4] = body.quaternion.x; this.wAnchorPrevQuat[i4 + 1] = body.quaternion.y; this.wAnchorPrevQuat[i4 + 2] = body.quaternion.z; this.wAnchorPrevQuat[i4 + 3] = body.quaternion.w;
                this.wAnchorCurrQuat[i4] = body.quaternion.x; this.wAnchorCurrQuat[i4 + 1] = body.quaternion.y; this.wAnchorCurrQuat[i4 + 2] = body.quaternion.z; this.wAnchorCurrQuat[i4 + 3] = body.quaternion.w;
            }
            this.physicsRemainder = 0;
            this.frameSubsteps = 0;
        });
        return this;
    }

    resetAnchorInterpolation() {
        if (this.disposed) return this;
        for (const i of this.anchorIndices) {
            const i4 = i * 4;
            this.wAnchorPrevPos[i4] = this.wAnchorCurrPos[i4];
            this.wAnchorPrevPos[i4 + 1] = this.wAnchorCurrPos[i4 + 1];
            this.wAnchorPrevPos[i4 + 2] = this.wAnchorCurrPos[i4 + 2];
            this.wAnchorPrevQuat[i4] = this.wAnchorCurrQuat[i4];
            this.wAnchorPrevQuat[i4 + 1] = this.wAnchorCurrQuat[i4 + 1];
            this.wAnchorPrevQuat[i4 + 2] = this.wAnchorCurrQuat[i4 + 2];
            this.wAnchorPrevQuat[i4 + 3] = this.wAnchorCurrQuat[i4 + 3];
        }
        this.physicsRemainder = 0;
        return this;
    }

    syncPausedTransform() {
        if (this.disposed) return this;
        this._withPhysicsSpace(() => {
            this.pausedTransform.copy(this.physicsTransform).invert().premultiply(this.mesh.matrixWorld);
            this.pausedRotation.setFromRotationMatrix(this.pausedTransform).normalize();
            for (let i = 0; i < this.bodies.length; i++) {
                const body = this.bodies[i];
                const i4 = i * 4;
                body.position.set(this.wPos[i4], this.wPos[i4 + 1], this.wPos[i4 + 2]).applyMatrix4(this.pausedTransform);
                body.quaternion.set(this.wQuat[i4], this.wQuat[i4 + 1], this.wQuat[i4 + 2], this.wQuat[i4 + 3]).premultiply(this.pausedRotation).normalize();
                if (body.params.type === 0 && body.params.boneIndex !== -1) {
                    this._bonePose(body, body.position, body.quaternion);
                } else if (body.positionDriven) {
                    this._bonePose(body, this.lever, this.frameRotation);
                    body.position.copy(this.lever);
                }
                this.wPos[i4] = body.position.x; this.wPos[i4 + 1] = body.position.y; this.wPos[i4 + 2] = body.position.z;
                this.wQuat[i4] = body.quaternion.x; this.wQuat[i4 + 1] = body.quaternion.y; this.wQuat[i4 + 2] = body.quaternion.z; this.wQuat[i4 + 3] = body.quaternion.w;
                this.wVel[i4] = 0; this.wVel[i4 + 1] = 0; this.wVel[i4 + 2] = 0;
                this.wAng[i4] = 0; this.wAng[i4 + 1] = 0; this.wAng[i4 + 2] = 0;
                this.wAnchorPrevPos[i4] = this.wAnchorCurrPos[i4] = body.position.x;
                this.wAnchorPrevPos[i4 + 1] = this.wAnchorCurrPos[i4 + 1] = body.position.y;
                this.wAnchorPrevPos[i4 + 2] = this.wAnchorCurrPos[i4 + 2] = body.position.z;
                this.wAnchorPrevQuat[i4] = this.wAnchorCurrQuat[i4] = body.quaternion.x;
                this.wAnchorPrevQuat[i4 + 1] = this.wAnchorCurrQuat[i4 + 1] = body.quaternion.y;
                this.wAnchorPrevQuat[i4 + 2] = this.wAnchorCurrQuat[i4 + 2] = body.quaternion.z;
                this.wAnchorPrevQuat[i4 + 3] = this.wAnchorCurrQuat[i4 + 3] = body.quaternion.w;
            }
            this._updateBones();
        });
        return this;
    }

    setWindSettings(settings) {
        this.windSettings = normalizeWindSettings(settings);
        this.windDirection = windFlowDirection(this.windSettings);
        if (!this.windSettings.enabled) this.windState.strength = 0;
        return this;
    }

    setWind(settings) {
        return this.setWindSettings(settings);
    }

    setGravity(value) {
        if (value) this.gravity.copy(value);
        return this;
    }

    resetMotion() {
        if (this.disposed) return this;
        for (let i = 0; i < this.bodies.length; i++) {
            const i4 = i * 4;
            this.wVel[i4] = 0; this.wVel[i4 + 1] = 0; this.wVel[i4 + 2] = 0;
            this.wAng[i4] = 0; this.wAng[i4 + 1] = 0; this.wAng[i4 + 2] = 0;
        }
        this.physicsRemainder = 0;
        this.frameSubsteps = 0;
        return this;
    }

    getBodyPose(index, position, quaternion) {
        const body = this.bodies[index];
        if (!body) return false;
        const i4 = index * 4;
        if (position) position.set(this.wPos[i4], this.wPos[i4 + 1], this.wPos[i4 + 2]);
        if (quaternion) quaternion.set(this.wQuat[i4], this.wQuat[i4 + 1], this.wQuat[i4 + 2], this.wQuat[i4 + 3]);
        return true;
    }

    getState() {
        return {
            solver: this.engine,
            backend: activeWasmBackend,
            bodyCount: this.bodies.length,
            jointCount: this.constraints.length,
            substeps: this.frameSubsteps,
            frameMs: this.frameMs
        };
    }

    setStabilityReferenceHz(value) {
        this.stabilityReferenceHz = normalizeWebStabilityReference(value);
        return this;
    }

    warmup(cycles = 60) {
        for (let i = 0; i < cycles; i++) this.update(1 / 60);
        return this;
    }

    _updateBones() {
        for (const i of this.dynamicBoneIndices) {
            const body = this.bodies[i];
            const i4 = i * 4;
            body.position.set(this.wPos[i4], this.wPos[i4 + 1], this.wPos[i4 + 2]);
            body.quaternion.set(this.wQuat[i4], this.wQuat[i4 + 1], this.wQuat[i4 + 2], this.wQuat[i4 + 3]);
            this.matrix.compose(body.position, body.quaternion, this.unitScale).multiply(body.inverseOffset);
            this.matrix.decompose(this.position, this.rotation, this.lever);
            const bone = body.bone;
            if (bone.parent) {
                bone.parent.updateWorldMatrix(true, false);
                bone.parent.getWorldQuaternion(this.frameRotation).invert();
                bone.quaternion.copy(this.frameRotation.multiply(this.rotation)).normalize();
                if (body.params.type === 1) {
                    this.invParentMatrix.copy(bone.parent.matrixWorld).invert();
                    bone.position.copy(this.position).applyMatrix4(this.invParentMatrix);
                }
            } else {
                bone.quaternion.copy(this.rotation);
                if (body.params.type === 1) bone.position.copy(this.position);
            }
            bone.updateMatrix();
        }
    }

    update(delta) {
        if (this.disposed || !Number.isFinite(delta) || delta <= 0) return this;
        const started = performance.now();
        if (this.windSettings.enabled) {
            this.mesh.getWorldQuaternion(this.windSceneRotation);
        }
        this._withPhysicsSpace(() => {
            const h = this.unitStep;
            const cappedDelta = Math.min(delta, 0.05);
            let steps = 0;
            if (this.mode === 'xpbd') {
                steps = Math.max(1, Math.min(30, Math.round(this.stabilityReferenceHz || 6)));
            } else {
                this.physicsRemainder += cappedDelta;
                const due = Math.floor(this.physicsRemainder / h + 1e-9);
                steps = Math.min(due, 3);
                this.physicsRemainder = Math.max(0, this.physicsRemainder - due * h);
                if (steps <= 0) {
                    this.frameSubsteps = 0;
                    this._updateBones();
                    return;
                }
            }

            // 采样 Kinematic 与位置驱动锚点，同时监测单帧最大旋转角用于快速旋转自适应子步
            let minAbsDot = 1;
            for (const i of this.anchorIndices) {
                const body = this.bodies[i];
                const i4 = i * 4;
                const prevQx = this.wAnchorCurrQuat[i4];
                const prevQy = this.wAnchorCurrQuat[i4 + 1];
                const prevQz = this.wAnchorCurrQuat[i4 + 2];
                const prevQw = this.wAnchorCurrQuat[i4 + 3];
                this.wAnchorPrevPos[i4] = this.wAnchorCurrPos[i4];
                this.wAnchorPrevPos[i4 + 1] = this.wAnchorCurrPos[i4 + 1];
                this.wAnchorPrevPos[i4 + 2] = this.wAnchorCurrPos[i4 + 2];
                this.wAnchorPrevQuat[i4] = prevQx;
                this.wAnchorPrevQuat[i4 + 1] = prevQy;
                this.wAnchorPrevQuat[i4 + 2] = prevQz;
                this.wAnchorPrevQuat[i4 + 3] = prevQw;
                this._bonePose(body, body.position, body.quaternion);
                this.wAnchorCurrPos[i4] = body.position.x;
                this.wAnchorCurrPos[i4 + 1] = body.position.y;
                this.wAnchorCurrPos[i4 + 2] = body.position.z;
                this.wAnchorCurrQuat[i4] = body.quaternion.x;
                this.wAnchorCurrQuat[i4 + 1] = body.quaternion.y;
                this.wAnchorCurrQuat[i4 + 2] = body.quaternion.z;
                this.wAnchorCurrQuat[i4 + 3] = body.quaternion.w;
                if (body.params.type === 0) {
                    const absDot = Math.abs(
                        prevQx * body.quaternion.x + prevQy * body.quaternion.y
                        + prevQz * body.quaternion.z + prevQw * body.quaternion.w
                    );
                    if (absDot < minAbsDot) minAbsDot = absDot;
                }
            }

            // 快速旋转时（单帧转角 > ~8°）按每子步 <= ~8° 自动细分，静止/慢速保持原 steps 零额外开销
            const totalDt = steps * h;
            let effectiveSteps = steps;
            let effectiveH = h;
            if (this.mode !== 'xpbd' && minAbsDot < 0.9975) {
                const maxAngle = 2 * Math.acos(Math.min(1, minAbsDot));
                const rotSteps = Math.ceil(maxAngle / 0.14);
                effectiveSteps = Math.min(8, Math.max(steps, rotSteps));
                effectiveH = totalDt / effectiveSteps;
            }

            // 按实际子步步长计算与 Bullet 兼容的 stopErp
            const stopErp = 1 - Math.pow(1 - 0.475, this.stabilityReferenceHz * effectiveH);

            let windOn = 0;
            let windStr = 0;
            if (this.windSettings.enabled) {
                windStr = advanceWindState(this.windState, totalDt, this.windSettings, false);
                if (windStr > 0) {
                    windOn = 1;
                    this.frameRotation.copy(this.windSceneRotation).invert();
                    this.windVector.set(this.windDirection.x, this.windDirection.y, this.windDirection.z).applyQuaternion(this.frameRotation);
                    this.mesh.getWorldQuaternion(this.frameRotation);
                    this.windVector.applyQuaternion(this.frameRotation);
                }
            }

            // Single zero-overhead WASM SIMD call for all substeps!
            if (this.mode === 'xpbd') {
                this.wasm.exports.step_world_xpbd(
                    steps,
                    cappedDelta,
                    this.gravity.x, this.gravity.y, this.gravity.z,
                    windOn,
                    this.windVector.x, this.windVector.y, this.windVector.z,
                    windStr, this.windSettings.gust || 0, this.simTime
                );
                this.simTime += cappedDelta;
                this.frameSubsteps = steps;
            } else {
                this.wasm.exports.step_world(
                    effectiveSteps,
                    this.pgsIters,
                    effectiveH,
                    this.gravity.x, this.gravity.y, this.gravity.z,
                    stopErp,
                    windOn,
                    this.windVector.x, this.windVector.y, this.windVector.z,
                    windStr, this.windSettings.gust || 0, this.simTime
                );
                this.simTime += totalDt;
                this.frameSubsteps = effectiveSteps;
            }
            this._updateBones();
        });
        this.frameMs = performance.now() - started;
        this.updateSequence += 1;
        return this;
    }

    dispose() {
        this.disposed = true;
        this.bodies = [];
        this.constraints = [];
        this.wasm = null;
    }
}
