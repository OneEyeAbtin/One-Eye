/**
 * Delta-time normalized critically damped spring & EMA filters.
 * Identical physics on 60 Hz, 120 Hz, 144 Hz, and 165 Hz displays.
 * Drops cleanly to settled=true so Canvas2D loops stop at 0 FPS when idle.
 */

export interface SpringState {
  value: number;
  velocity: number;
  target: number;
}

export function createSpring(initial = 0): SpringState {
  return { value: initial, velocity: 0, target: initial };
}

/**
 * Advances a critically damped spring by dt seconds (clamped <= 0.05s).
 * Returns true if the spring is still moving (dirty flag).
 */
export function stepSpring(
  state: SpringState,
  dtSec: number,
  stiffness = 120,
  epsilon = 0.001,
): boolean {
  const dt = Math.min(Math.max(dtSec, 0.0005), 0.05);
  const damping = 2 * Math.sqrt(stiffness);
  const disp = state.target - state.value;
  const accel = stiffness * disp - damping * state.velocity;

  state.velocity += accel * dt;
  state.value += state.velocity * dt;

  if (Math.abs(state.target - state.value) <= epsilon && Math.abs(state.velocity) <= epsilon) {
    state.value = state.target;
    state.velocity = 0;
    return false;
  }
  return true;
}

/**
 * Exponential Moving Average normalized for variable dt.
 */
export function stepEma(current: number, target: number, dtSec: number, tauSec = 0.25): number {
  const dt = Math.min(Math.max(dtSec, 0.0005), 0.1);
  const alpha = 1 - Math.exp(-dt / Math.max(tauSec, 0.01));
  return current + (target - current) * alpha;
}

/**
 * Capped device pixel ratio to protect RTX 4060 8 GB VRAM (<45 MiB browser budget).
 */
export function getSafeDpr(): number {
  return Math.min(window.devicePixelRatio || 1, 1.5);
}

/**
 * Pure geometric polar coordinate conversion for Canvas2D/SVG circular gauges.
 */
export function polarPoint(
  cx: number,
  cy: number,
  radius: number,
  angleRad: number,
): { x: number; y: number } {
  return {
    x: cx + Math.cos(angleRad) * radius,
    y: cy + Math.sin(angleRad) * radius,
  };
}
