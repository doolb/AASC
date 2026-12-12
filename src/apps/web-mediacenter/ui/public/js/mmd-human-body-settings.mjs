import { normalizeDampingMultipliers } from './mmd-human-body-damping.mjs';

export const BODY_STATES = Object.freeze(['Off', 'On', 'Hold', 'Comply']);
export function normalizeBodySettings(value = {}) {
    const number = (name, fallback, low, high) => Number.isFinite(value[name]) ? Math.max(low, Math.min(high, value[name])) : fallback;
    return { strength: number('strength', 0.85, 0.05, 1), damping: number('damping', 1, 0.2, 2.5),
        dampingMultipliers: normalizeDampingMultipliers(value.dampingMultipliers),
        gravity: value.gravity === true, freePelvis: value.freePelvis === true };
}
