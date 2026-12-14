import { AudioReactiveState } from './audioReactivity';
import {
  ClusterSide,
  LOOP_DURATION_SECONDS,
  computeBubbleMigrationStart,
  evaluateBubbleMigration,
  evaluateSurgeEnvelope,
  wrapLoopTime,
} from './clusterMath';

export interface PhysicsSphere {
  id: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  baseRadius: number;
  phase: number;
  /** Subtle uniform radius breathing [~0.98..1.02] so all mini-balls remain practically equal */
  scale: number;
  /** Living click-recoil squash [~-0.08..0.85]: positive squishes flat along squashAxis and bulges laterally */
  squash: number;
  /** Damped-spring velocity for organic living bounce-back */
  squashVel: number;
  /** Unit axis pointing inward along the poke/recoil direction */
  squashAxisX: number;
  squashAxisY: number;
  squashAxisZ: number;
  /** Smoothly decaying inward retraction hold [0..1] when clicked */
  recoilHold: number;
  /** Low-pass filtered visual coordinates that eliminate high-frequency collision micro-jitter */
  rx: number;
  ry: number;
  rz: number;
  /** Low-pass filtered visual squash for silky-smooth organic deformation */
  renderSquash: number;
  /** Low-pass filtered scale for smooth individual bubble development/bloom */
  renderScale: number;
  /** Deterministic staggered start time [0..0.60] for individual migration into central sphere */
  migrateStart: number;
  /** Current individual migration progress [0 = home cluster .. 1 = central merged sphere] */
  migrateT: number;
  /** Chromatic absorption [0..1] accumulated when touching opposite-cluster bubbles during fusion */
  colorAbsorption: number;
  /** Low-pass filtered visual color absorption for silky pigment infusion */
  renderColorAbsorption: number;
}

export interface SquashScales {
  axial: number;
  lateral: number;
}

/**
 * Converts a scalar squash value into volume-preserving axial/lateral scale multipliers
 * (lateral * lateral * axial === 1.0) so clicked mini-balls flatten and bulge organically.
 */
export function computeSquashScales(squash: number): SquashScales {
  const axial = Math.max(0.46, Math.min(1.12, 1.0 - squash * 0.56));
  const lateral = 1.0 / Math.sqrt(axial);
  return { axial, lateral };
}

export interface SphereSwarmConfig {
  side: ClusterSide;
  count: number;
  sphereRadius: number;
}

export interface RecoilMaterialProfile {
  /** Exponential decay rate for inward indentation hold (lower = slower viscous recovery) */
  holdDecay: number;
  /** Inward retraction pull strength while indented */
  retractForceGain: number;
  /** Damped-spring stiffness for squash recovery (higher = snappier elastic bounce) */
  springStiffness: number;
  /** Damped-spring damping coefficient (higher = thick viscous drag, lower = lively bounce) */
  springDamping: number;
  /** Minimum negative squash allowed during elastic pop-back rebound */
  reboundFloor: number;
  /** Visual low-pass filter speed for squash rendering */
  squashVisualRate: number;
  /** Multiplier for initial click recoil impulse */
  pokeImpulseScale: number;
}

/**
 * Maps `recoilElasticity` in [0, 1] from thick viscous gel (0) through balanced living tissue (0.5)
 * to snappy, bouncy rubbery elasticity (1).
 */
export function computeRecoilMaterialProfile(elasticity = 0.5): RecoilMaterialProfile {
  const e = Math.max(0, Math.min(1, elasticity));
  return {
    holdDecay: 1.4 + e * 4.2,
    retractForceGain: 21.5 - e * 4.5,
    springStiffness: 20.0 + e * 56.0,
    springDamping: 11.4 - e * 7.2,
    reboundFloor: -0.01 - e * 0.21,
    squashVisualRate: 11.0 + e * 22.0,
    pokeImpulseScale: 0.84 + e * 0.42,
  };
}

export interface SwarmStepInput {
  dt: number;
  loopTime: number;
  turbulence: number;
  /** Controls organic spacing / expansion of the packed bubbles */
  spacingFactor: number;
  /** Pointer position in cluster-local coordinates when hovering nearby */
  pointerLocal: { x: number; y: number; z: number } | null;
  pointerVelocity: { x: number; y: number };
  /** Decaying radial shockwave impulse [0..1] */
  pulseStrength: number;
  /** Click-recoil elasticity vs viscosity [0 = viscous .. 1 = elastic], defaults to 0.5 */
  recoilElasticity?: number;
  /** Envelope expansion multiplier during merge (1.0 separated -> ~1.255 unified) */
  envelopeScale?: number;
  /** Reorganization gain while merging so user pokes rapidly rejoin the pack */
  reorgBoost?: number;
  /** Normalized global fusion progress [0..1] driving staggered per-bubble migration */
  mergeProgress?: number;
  /** Home cluster center expressed in rig-local coordinates */
  homeOffsetLocal?: { x: number; y: number; z: number };
  /** Shared merge target center expressed in rig-local coordinates */
  sharedOffsetLocal?: { x: number; y: number; z: number };
  /** Fraction [0..1] of bubbles still remaining in this home cluster */
  homeRemainingRatio?: number;
  /** Fraction [0..1] of total bubbles currently gathered in the central sphere */
  centerFillRatio?: number;
  /** Optional smoothed microphone audio bands driving organic pulsing & gentle vibration */
  audio?: AudioReactiveState | null;
}

/** Deterministic PRNG (Mulberry32) so initial clusters pack reproducibly */
function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Computes bubble count and uniform radius so both clusters form crisp, tightly packed
 * macro-spheres made of practically equal-sized round mini-balls.
 */
export function getSwarmSpec(side: ClusterSide, density: number): SphereSwarmConfig {
  const clamped = Math.max(0.55, Math.min(1.5, density));
  const baseCount = side === 'left' ? 48 : 54;
  const count = Math.max(20, Math.round(baseCount * clamped));
  const baseRadius = side === 'left' ? 0.222 : 0.212;
  const radiusComp = Math.cbrt(baseCount / count);
  return {
    side,
    count,
    sphereRadius: baseRadius * radiusComp,
  };
}

/**
 * Creates a solidly packed, crisply spherical 3D cluster of uniform mini-balls.
 */
export function createSphereSwarm(config: SphereSwarmConfig): PhysicsSphere[] {
  const seed = config.side === 'left' ? 133742 : 982451;
  const rng = createSeededRng(seed);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const spheres: PhysicsSphere[] = [];

  for (let i = 0; i < config.count; i++) {
    // Uniform 3D ball distribution (solid interior + even spherical outer shell)
    const u = (i + 0.5) / config.count;
    const shellR = Math.cbrt(u) * 0.76;
    const y = 1 - 2 * ((i + 0.5) / config.count);
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;

    const x = Math.cos(theta) * ring * shellR;
    const yPos = y * shellR;
    const z = Math.sin(theta) * ring * shellR;

    spheres.push({
      id: i,
      x,
      y: yPos,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      // Practically identical size for every mini-ball (±1.5% micro-variation max)
      baseRadius: config.sphereRadius * (0.985 + rng() * 0.03),
      phase: (i / config.count) * Math.PI * 2 + rng() * 0.4,
      scale: 1,
      squash: 0,
      squashVel: 0,
      squashAxisX: 0,
      squashAxisY: 0,
      squashAxisZ: -1,
      recoilHold: 0,
      rx: x,
      ry: yPos,
      rz: z,
      renderSquash: 0,
      renderScale: 1,
      migrateStart: computeBubbleMigrationStart(config.side, x / 0.76, (i / config.count) * Math.PI * 2),
      migrateT: 0,
      colorAbsorption: 0,
      renderColorAbsorption: 0,
    });
  }

  // Settle cleanly into a tight, balanced, unmistakably spherical pack
  for (let s = 0; s < 55; s++) {
    stepSphereSwarm(spheres, config.side, {
      dt: 0.016,
      loopTime: 0,
      turbulence: 0.15,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
    });
  }

  for (let i = 0; i < spheres.length; i++) {
    spheres[i].vx *= 0.15;
    spheres[i].vy *= 0.15;
    spheres[i].vz *= 0.15;
    spheres[i].rx = spheres[i].x;
    spheres[i].ry = spheres[i].y;
    spheres[i].rz = spheres[i].z;
    spheres[i].renderSquash = 0;
    spheres[i].renderScale = spheres[i].scale;
    spheres[i].migrateStart = computeBubbleMigrationStart(
      config.side,
      spheres[i].x / 0.78,
      spheres[i].phase,
    );
  }

  return spheres;
}

/**
 * Triggers a living-organism recoil and squish on a clicked mini-ball and its surrounding tissue.
 * The clicked bubble retreats inward along `inwardDir` (blended toward the cluster center) and
 * flattens/bulges laterally while neighboring bubbles sympathetically contract and yield around it.
 */
export function pokeSphereSwarm(
  spheres: PhysicsSphere[],
  targetIndex: number,
  inwardDir: { x: number; y: number; z: number },
  strength = 1.0,
  recoilElasticity = 0.5,
): void {
  if (targetIndex < 0 || targetIndex >= spheres.length) return;
  const target = spheres[targetIndex];
  const power = Math.max(0.1, Math.min(1.6, strength));
  const profile = computeRecoilMaterialProfile(recoilElasticity);
  const impulsePower = power * profile.pokeImpulseScale;

  // Normalize click inward direction
  let dx = inwardDir.x;
  let dy = inwardDir.y;
  let dz = inwardDir.z;
  const dLen = Math.hypot(dx, dy, dz);
  if (dLen > 1e-5) {
    dx /= dLen;
    dy /= dLen;
    dz /= dLen;
  } else {
    dx = 0;
    dy = 0;
    dz = -1;
  }

  // Blend with inward radial vector toward cluster center so clicked bubbles always sink into the body
  const tr = Math.hypot(target.x, target.y, target.z);
  let ax = dx;
  let ay = dy;
  let az = dz;
  if (tr > 1e-4) {
    ax = dx * 0.62 + (-target.x / tr) * 0.38;
    ay = dy * 0.62 + (-target.y / tr) * 0.38;
    az = dz * 0.62 + (-target.z / tr) * 0.38;
    const aLen = Math.hypot(ax, ay, az);
    if (aLen > 1e-5) {
      ax /= aLen;
      ay /= aLen;
      az /= aLen;
    }
  }

  // Direct clicked mini-ball: fluid inward acceleration + spring-driven squash scaled by elasticity/viscosity
  target.squash = Math.min(0.84, target.squash + 0.18 * power);
  target.squashVel += 7.6 * impulsePower;
  target.squashAxisX = ax;
  target.squashAxisY = ay;
  target.squashAxisZ = az;
  target.recoilHold = Math.min(1.0, target.recoilHold + 1.0 * power);

  target.vx += ax * 3.0 * impulsePower;
  target.vy += ay * 3.0 * impulsePower;
  target.vz += az * 3.0 * impulsePower;

  // Living tissue sympathetic reaction in surrounding mini-balls
  const maxInfluenceR = 0.84;
  for (let i = 0; i < spheres.length; i++) {
    if (i === targetIndex) continue;
    const s = spheres[i];
    const rx = s.x - target.x;
    const ry = s.y - target.y;
    const rz = s.z - target.z;
    const dist = Math.hypot(rx, ry, rz);
    if (dist >= maxInfluenceR || dist < 1e-5) continue;

    const falloff = Math.pow(1 - dist / maxInfluenceR, 1.45);
    const nx = rx / dist;
    const ny = ry / dist;
    const nz = rz / dist;

    // Tangential parting component perpendicular to inwardDir (surrounding cells yield around the dimple)
    const proj = nx * ax + ny * ay + nz * az;
    const tx = nx - ax * proj;
    const ty = ny - ay * proj;
    const tz = nz - az * proj;
    const tLen = Math.hypot(tx, ty, tz);

    if (dist < 0.58) {
      // Immediate neighbors sympathetically recoil inward and squeeze softly
      s.squash = Math.min(0.62, s.squash + 0.1 * falloff * power);
      s.squashVel += 3.7 * falloff * impulsePower;
      s.squashAxisX = ax;
      s.squashAxisY = ay;
      s.squashAxisZ = az;
      s.recoilHold = Math.min(0.85, s.recoilHold + 0.52 * falloff * power);

      s.vx += ax * 1.2 * falloff * impulsePower;
      s.vy += ay * 1.2 * falloff * impulsePower;
      s.vz += az * 1.2 * falloff * impulsePower;
    }

    if (tLen > 1e-4) {
      const partImpulse = 1.05 * falloff * impulsePower;
      s.vx += (tx / tLen) * partImpulse;
      s.vy += (ty / tLen) * partImpulse;
      s.vz += (tz / tLen) * partImpulse;
    }
  }
}

/**
 * Advances the smooth cyclic bubble-packing simulation by `dt` seconds.
 * Guarantees:
 * - All mini-balls stay practically identical in size (no giant vs tiny distortion)
 * - Continuous, graceful cyclic packing reorganization (smooth gliding & inner-outer convection)
 * - Strict spherical envelope confinement so the macro-shape ALWAYS reads unmistakably as a round sphere
 * - Gentle, cohesive cursor stirring without sudden harsh deformation
 */
export function stepSphereSwarm(
  spheres: PhysicsSphere[],
  side: ClusterSide,
  input: SwarmStepInput,
): void {
  const n = spheres.length;
  if (n === 0) return;

  const dt = Math.min(0.032, Math.max(0.002, input.dt));
  const substeps = 3;
  const h = dt / substeps;

  const u = wrapLoopTime(input.loopTime) / LOOP_DURATION_SECONDS;
  const theta = u * Math.PI * 2;
  const surge = evaluateSurgeEnvelope(input.loopTime);
  const turb = Math.max(0, Math.min(2.0, input.turbulence));

  // Keep spacing tightly centered around a dense spherical pack pressing smoothly against the outer membrane
  const spacing = 0.9 + Math.max(0, Math.min(1.6, input.spacingFactor)) * 0.1;
  const envScale = Math.max(0.85, Math.min(1.4, input.envelopeScale ?? 1.0));
  const reorg = Math.max(1.0, Math.min(2.6, input.reorgBoost ?? 1.0));
  const baseEnvelopeR = 0.8 * spacing;
  const sphereEnvelopeR = baseEnvelopeR * envScale;

  const mergeProgress = Math.max(0, Math.min(1, input.mergeProgress ?? 0));
  const isStreaming =
    mergeProgress > 0.001 &&
    input.homeOffsetLocal !== undefined &&
    input.sharedOffsetLocal !== undefined;
  const homeOff = input.homeOffsetLocal ?? { x: 0, y: 0, z: 0 };
  const sharedOff = input.sharedOffsetLocal ?? { x: 0, y: 0, z: 0 };
  const homeRemRatio = Math.max(0.14, Math.min(1.0, input.homeRemainingRatio ?? 1.0));
  const centerFillRatio = Math.max(0.06, Math.min(1.0, input.centerFillRatio ?? 0.0));
  const homePackR = baseEnvelopeR * Math.cbrt(homeRemRatio);
  const centerPackR = baseEnvelopeR * (0.56 + 0.695 * Math.cbrt(centerFillRatio));

  // Rich, expressive individual mini-ball convective circulation & neighbor-swapping
  const flowStrength = (side === 'left' ? 2.15 : 2.55) * (0.78 + 0.55 * surge) * turb;
  const swirlSign = side === 'left' ? 1.0 : -1.0;

  // Balanced cohesive gravity + gentle viscous gliding
  const centerPull = (6.8 / Math.max(0.8, spacing)) * reorg;
  const collisionStiffness = 52.0;
  const damping = Math.exp(-5.8 * h);

  const ptr = input.pointerLocal;
  const ptrVx = input.pointerVelocity.x;
  const ptrVy = input.pointerVelocity.y;
  const recoilProfile = computeRecoilMaterialProfile(input.recoilElasticity ?? 0.5);
  const audio = input.audio;
  const audioActive = audio !== undefined && audio !== null && (audio.level > 0.004 || audio.beatPulse > 0.004);
  const audioBass = audioActive ? audio!.bass : 0;
  const audioMid = audioActive ? audio!.mid : 0;
  const audioTreble = audioActive ? audio!.treble : 0;
  const audioBeat = audioActive ? audio!.beatPulse : 0;
  const audioTime = input.loopTime;

  // Update each bubble's individual staggered migration state & natural development bloom
  const targetXArr = isStreaming ? new Float64Array(n) : null;
  const targetYArr = isStreaming ? new Float64Array(n) : null;
  const targetZArr = isStreaming ? new Float64Array(n) : null;
  const localEnvArr = isStreaming ? new Float64Array(n) : null;
  const arcLiftArr = isStreaming ? new Float64Array(n) : null;

  for (let i = 0; i < n; i++) {
    const s = spheres[i];
    let cxTarget = 0;
    let cyTarget = 0;
    let czTarget = 0;
    let envR = sphereEnvelopeR;

    if (isStreaming) {
      const mig = evaluateBubbleMigration(s.migrateStart, mergeProgress);
      s.migrateT = mig.t;
      const arcY = Math.sin(s.phase * 1.9) * 0.28 * mig.arcLift;
      const arcZ = Math.cos(s.phase * 2.3) * 0.24 * mig.arcLift;
      cxTarget = homeOff.x + (sharedOff.x - homeOff.x) * mig.t;
      cyTarget = homeOff.y + (sharedOff.y - homeOff.y) * mig.t + arcY;
      czTarget = homeOff.z + (sharedOff.z - homeOff.z) * mig.t + arcZ;
      // Smoothly transition bubble envelope from shrinking home cluster -> compact flying droplet -> growing central sphere
      const baseEnv = homePackR + (centerPackR - homePackR) * mig.t;
      envR = baseEnv * (1.0 - 0.35 * mig.arcLift);
      targetXArr![i] = cxTarget;
      targetYArr![i] = cyTarget;
      targetZArr![i] = czTarget;
      localEnvArr![i] = envR;
      arcLiftArr![i] = mig.arcLift;
    } else {
      s.migrateT = 0;
    }

    const rNow = Math.hypot(s.x - cxTarget, s.y - cyTarget, s.z - czTarget);
    const surfaceMaturity = Math.min(1.0, rNow / Math.max(0.2, envR));
    const growthWave = Math.sin(theta * 3.0 + s.phase * 1.4) * 0.032 * Math.min(1.25, turb);
    const radialBloom = (surfaceMaturity - 0.55) * 0.085;
    let hoverBloom = 0;
    if (ptr) {
      const hd = Math.hypot(s.x - ptr.x, s.y - ptr.y, s.z - ptr.z);
      if (hd < 0.72) {
        hoverBloom = (1 - hd / 0.72) * 0.038;
      }
    }
    // Synchronized organic audio pulsing: warm bass expansion + staggered mid-frequency shimmer + beat pop
    let audioScale = 0;
    if (audioActive) {
      const sidePhase = side === 'left' ? 0.0 : 1.35;
      const midWave = Math.sin(audioTime * 11.5 + s.phase * 2.2 + sidePhase);
      const trebleShimmer = Math.cos(audioTime * 26.0 + s.phase * 4.1) * audioTreble * 0.018;
      audioScale =
        audioBass * 0.055 +
        midWave * audioMid * 0.042 +
        audioBeat * 0.05 +
        trebleShimmer;
    }
    s.scale = Math.max(
      0.88,
      Math.min(
        1.12,
        0.995 + radialBloom + growthWave + hoverBloom + input.pulseStrength * 0.028 + audioScale,
      ),
    );
  }

  for (let step = 0; step < substeps; step++) {
    for (let i = 0; i < n; i++) {
      const s = spheres[i];
      const tx = isStreaming ? targetXArr![i] : 0;
      const ty = isStreaming ? targetYArr![i] : 0;
      const tz = isStreaming ? targetZArr![i] : 0;
      const envR = isStreaming ? localEnvArr![i] : sphereEnvelopeR;
      const arcLift = isStreaming ? arcLiftArr![i] : 0;

      const px = s.x - tx;
      const py = s.y - ty;
      const pz = s.z - tz;
      const rSq = px * px + py * py + pz * pz;
      const r = Math.sqrt(rSq) + 1e-6;
      const rx = px / r;
      const ry = py / r;
      const rz = pz / r;

      // Cohesive attraction toward this bubble's personal center (stronger while gliding mid-stream
      // so individual droplets flow purposefully across the gap and rapidly reorganize after user pokes)
      const streamGuidance = isStreaming
        ? 1.0 + arcLift * (2.6 + 0.8 * reorg) + (s.migrateT > 0.85 ? -0.15 : 0)
        : 1.0;
      const pull = centerPull * streamGuidance * (1.0 + 0.42 * r);
      let fx = -px * pull;
      let fy = -py * pull;
      let fz = -pz * pull;

      // Smooth spherical envelope wall: outer bubbles glide cleanly along the membrane without jutting out
      if (r > envR * 0.9) {
        const excess = r - envR * 0.9;
        const wallForce = excess * (isStreaming && arcLift > 0.2 ? 26.0 : 48.0);
        fx -= rx * wallForce;
        fy -= ry * wallForce;
        fz -= rz * wallForce;
      }

      // Expressive 3D convective upwelling & subduction + individual eddy currents:
      // Slightly gentler while mid-flight so droplets glide in crisp, graceful streams
      const flowAtten = 1.0 - arcLift * 0.55;
      const ph = s.phase;
      const k1 = 3.1;
      const k2 = 2.4;
      const tFlow = theta * (side === 'left' ? 4.0 : 5.0);
      let cx =
        Math.sin(py * k1 + tFlow + ph * 0.65) * Math.cos(pz * k2 - tFlow * 0.6) +
        0.55 * Math.cos(pz * 3.4 + theta * 3.0 + ph * 1.15);
      let cy =
        Math.sin(pz * k1 - tFlow * 0.75 + ph * 0.55) * Math.cos(px * k2 + tFlow * 0.55) +
        0.55 * Math.sin(px * 3.4 - theta * 3.0 + ph * 1.1);
      let cz =
        Math.sin(px * k1 + tFlow * 0.7 - ph * 0.6) * Math.cos(py * k2 - tFlow * 0.55) +
        0.55 * Math.cos(py * 3.2 + theta * 4.0 - ph * 1.2);

      // Individual radial breathing/buoyancy cycle: pushes bubbles smoothly between inner core and outer shell
      const buoyancy = Math.sin(theta * 2.0 + ph * 1.7) * 0.58;
      cx += rx * buoyancy;
      cy += ry * buoyancy;
      cz += rz * buoyancy;

      // Attenuate outward radial component right near the membrane so bubbles glide smoothly along the spherical boundary
      const radialDot = cx * rx + cy * ry + cz * rz;
      if (radialDot > 0 && r > envR * 0.74) {
        const suppress = Math.min(0.88, ((r - envR * 0.74) / Math.max(0.05, envR * 0.26)) * 0.88);
        cx -= rx * radialDot * suppress;
        cy -= ry * radialDot * suppress;
        cz -= rz * radialDot * suppress;
      }

      fx += cx * flowStrength * flowAtten;
      fy += cy * flowStrength * flowAtten;
      fz += cz * flowStrength * flowAtten;

      // Differential inner-vs-outer counter-circulation so layers slide organically past one another
      const layerSign = r < envR * 0.52 ? -swirlSign : swirlSign;
      const swirlForce = (0.95 + 0.5 * surge) * turb * layerSign * flowAtten;
      fx += (-pz * 0.78 - py * 0.42) * swirlForce;
      fy += (px * 0.45 - pz * 0.26) * swirlForce;
      fz += (px * 0.78 + py * 0.34) * swirlForce;

      // Gentle elastic breathing wave on "Pulso"
      if (input.pulseStrength > 0.005) {
        const wave = 0.65 + 0.35 * Math.sin(ph + input.pulseStrength * 6.0);
        const burst = input.pulseStrength * 4.5 * wave;
        fx += rx * burst;
        fy += ry * burst;
        fz += rz * burst;
      }

      // Smooth microphone-reactive pulsing & harmonic micro-vibration
      if (audioActive) {
        const sidePhase = side === 'left' ? 0.0 : 1.5;
        // Deep radial bass breathing + tactile beat accent (kept inside the crisp spherical silhouette)
        const radialPulse =
          (audioBass * 2.4 + audioBeat * 4.2) *
          (0.65 + 0.35 * Math.sin(audioTime * 9.0 + ph * 1.6 + sidePhase));
        fx += rx * radialPulse * flowAtten;
        fy += ry * radialPulse * flowAtten;
        fz += rz * radialPulse * flowAtten;

        // Delicate high-frequency shimmer / vibration synced to voice & treble harmonics
        const vibAmp = (audioMid * 1.25 + audioTreble * 2.45) * flowAtten;
        if (vibAmp > 0.01) {
          const vxWave = Math.sin(audioTime * 27.0 + ph * 3.7 + py * 4.0);
          const vyWave = Math.cos(audioTime * 24.5 - ph * 3.1 + pz * 4.0);
          const vzWave = Math.sin(audioTime * 29.0 + ph * 4.3 - px * 4.0);
          fx += vxWave * vibAmp;
          fy += vyWave * vibAmp;
          fz += vzWave * vibAmp;
        }
      }

      // Lively per-bubble hover stirring without holding mouse button (bubbles part & swirl directly under cursor)
      if (ptr) {
        const dx = px - ptr.x;
        const dy = py - ptr.y;
        const dz = pz - ptr.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        const influenceR = 1.18;
        if (distSq < influenceR * influenceR) {
          const dist = Math.sqrt(distSq) + 1e-4;
          const falloff = (1.0 - dist / influenceR) * (1.0 - dist / influenceR);
          // Tangential fluid drag in cursor direction + gentle local parting ripple
          fx += ptrVx * falloff * 12.5 + (dx / dist) * falloff * 2.6;
          fy += ptrVy * falloff * 12.5 + (dy / dist) * falloff * 2.6;
          fz += (dz / dist) * falloff * 1.9;
        }
      }

      // Living click-recoil retraction & damped-spring squash recovery tuned by recoilElasticity
      if (s.recoilHold > 0.002) {
        const retractForce = s.recoilHold * recoilProfile.retractForceGain;
        fx += s.squashAxisX * retractForce;
        fy += s.squashAxisY * retractForce;
        fz += s.squashAxisZ * retractForce;
        s.recoilHold *= Math.exp(-recoilProfile.holdDecay * h);
        if (s.recoilHold < 0.002) s.recoilHold = 0;
      }

      if (Math.abs(s.squash) > 0.0005 || Math.abs(s.squashVel) > 0.0005 || s.recoilHold > 0.002) {
        const targetSquash = s.recoilHold * 0.46;
        const springAcc =
          (targetSquash - s.squash) * recoilProfile.springStiffness -
          s.squashVel * recoilProfile.springDamping;
        s.squashVel += springAcc * h;
        s.squash += s.squashVel * h;
        if (s.squash < recoilProfile.reboundFloor) {
          s.squash = recoilProfile.reboundFloor;
          s.squashVel *= -0.25;
        } else if (s.squash > 0.86) {
          s.squash = 0.86;
          s.squashVel *= -0.2;
        }
        if (
          s.recoilHold === 0 &&
          Math.abs(s.squash) < 0.001 &&
          Math.abs(s.squashVel) < 0.002
        ) {
          s.squash = 0;
          s.squashVel = 0;
        }
      }

      s.vx += fx * h;
      s.vy += fy * h;
      s.vz += fz * h;
    }

    // Soft elastic sphere-sphere collision resolution
    for (let i = 0; i < n; i++) {
      const a = spheres[i];
      const ra = a.baseRadius * a.scale * spacing;
      for (let j = i + 1; j < n; j++) {
        const b = spheres[j];
        const rb = b.baseRadius * b.scale * spacing;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        // Snug 0.88 packing ratio keeps the surface smooth, plush, and solid
        const minDist = (ra + rb) * 0.88;
        const distSq = dx * dx + dy * dy + dz * dz;

        if (distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq);
          let nx: number;
          let ny: number;
          let nz: number;
          if (dist > 1e-5) {
            nx = dx / dist;
            ny = dy / dist;
            nz = dz / dist;
          } else {
            nx = 1;
            ny = 0;
            nz = 0;
          }
          const overlap = minDist - dist;
          const impulse = overlap * collisionStiffness * h;

          a.vx -= nx * impulse;
          a.vy -= ny * impulse;
          a.vz -= nz * impulse;
          b.vx += nx * impulse;
          b.vy += ny * impulse;
          b.vz += nz * impulse;

          const corr = overlap * 0.09;
          a.x -= nx * corr;
          a.y -= ny * corr;
          a.z -= nz * corr;
          b.x += nx * corr;
          b.y += ny * corr;
          b.z += nz * corr;
        }
      }
    }

    // Integrate with smooth fluid damping & soft spherical boundary confinement
    for (let i = 0; i < n; i++) {
      const s = spheres[i];
      s.vx *= damping;
      s.vy *= damping;
      s.vz *= damping;

      // Moderate velocity ceiling (higher during streaming glide or active click recoil)
      const isInFlight = isStreaming && arcLiftArr![i] > 0.08;
      const maxSpeed = s.recoilHold > 0.05 ? 3.2 : isInFlight ? 2.85 : 1.55;
      const speedSq = s.vx * s.vx + s.vy * s.vy + s.vz * s.vz;
      if (speedSq > maxSpeed * maxSpeed) {
        const inv = maxSpeed / Math.sqrt(speedSq);
        s.vx *= inv;
        s.vy *= inv;
        s.vz *= inv;
      }

      s.x += s.vx * h;
      s.y += s.vy * h;
      s.z += s.vz * h;

      // Smooth spherical shell cap around each bubble's active home/stream/center envelope
      const tx = isStreaming ? targetXArr![i] : 0;
      const ty = isStreaming ? targetYArr![i] : 0;
      const tz = isStreaming ? targetZArr![i] : 0;
      const dx = s.x - tx;
      const dy = s.y - ty;
      const dz = s.z - tz;
      const r = Math.hypot(dx, dy, dz);
      const envR = isStreaming ? localEnvArr![i] : sphereEnvelopeR;
      const maxR = isStreaming && arcLiftArr![i] > 0.15 ? Math.max(0.75, envR * 1.35) : envR * 1.02;
      if (r > maxR) {
        const k = maxR / r;
        s.x = tx + dx * k;
        s.y = ty + dy * k;
        s.z = tz + dz * k;
        const nx = dx / r;
        const ny = dy / r;
        const nz = dz / r;
        const vRad = s.vx * nx + s.vy * ny + s.vz * nz;
        if (vRad > 0) {
          s.vx -= nx * vRad * 0.85;
          s.vy -= ny * vRad * 0.85;
          s.vz -= nz * vRad * 0.85;
        }
      }
    }
  }

  // Smooth exponential low-pass visual filter removes any remaining collision micro-jitter
  const posAlpha = 1 - Math.exp(-20.0 * dt);
  const squashAlpha = 1 - Math.exp(-recoilProfile.squashVisualRate * dt);
  const scaleAlpha = 1 - Math.exp(-12.0 * dt);
  const colorAlpha = 1 - Math.exp(-6.5 * dt);
  const colorDecay = mergeProgress < 0.08 ? Math.exp(-1.9 * dt) : 1.0;

  for (let i = 0; i < n; i++) {
    const s = spheres[i];
    if (colorDecay < 1.0 && s.colorAbsorption > 0) {
      s.colorAbsorption *= colorDecay;
      if (s.colorAbsorption < 0.002) s.colorAbsorption = 0;
    }
    s.rx += (s.x - s.rx) * posAlpha;
    s.ry += (s.y - s.ry) * posAlpha;
    s.rz += (s.z - s.rz) * posAlpha;
    s.renderSquash += (s.squash - s.renderSquash) * squashAlpha;
    s.renderScale += (s.scale - s.renderScale) * scaleAlpha;
    s.renderColorAbsorption += (s.colorAbsorption - s.renderColorAbsorption) * colorAlpha;
  }
}

export interface ClusterWorldTransform {
  /** Cluster group offset relative to the shared midpoint */
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  /** Row-major 3x3 orthonormal rotation matrix of the cluster group */
  rot: readonly [number, number, number, number, number, number, number, number, number];
  /** Uniform scale of the cluster group */
  scale: number;
}

export interface CrossClusterMergeInput {
  dt: number;
  /** Merge blend progress [0..1] */
  blendFactor: number;
  /** Mid-merge double-helix chromatic swirl pulse [0..1] */
  swirlPulse: number;
  /** Rapid reorganization multiplier [1..2.4] while fusion is actively running */
  reorgBoost: number;
  /** Spacing factor from user controls */
  spacingFactor: number;
  /** Unified merged envelope radius in shared world units */
  mergedEnvelopeR: number;
}

/**
 * Resolves real 3D soft-body interlocking, magnetic cohesion, chromatic swirling weave, and
 * rapid user-disturbance reorganization between the left and right mini-ball swarms during fusion.
 */
export function stepCrossClusterMerge(
  leftSpheres: PhysicsSphere[],
  rightSpheres: PhysicsSphere[],
  leftTf: ClusterWorldTransform,
  rightTf: ClusterWorldTransform,
  input: CrossClusterMergeInput,
): void {
  const blend = Math.max(0, Math.min(1, input.blendFactor));
  if (blend <= 0.005) return;

  const dt = Math.min(0.032, Math.max(0.002, input.dt));
  const spacing = 0.9 + Math.max(0, Math.min(1.6, input.spacingFactor)) * 0.1;
  const nL = leftSpheres.length;
  const nR = rightSpheres.length;
  if (nL === 0 || nR === 0) return;

  const lRot = leftTf.rot;
  const rRot = rightTf.rot;
  const lScale = Math.max(0.1, leftTf.scale);
  const rScale = Math.max(0.1, rightTf.scale);
  const invLScale = 1 / lScale;
  const invRScale = 1 / rScale;

  // Scratch world coordinates for fast zero-GC cross-cluster collision & swirling
  const lWx = new Float64Array(nL);
  const lWy = new Float64Array(nL);
  const lWz = new Float64Array(nL);
  const rWx = new Float64Array(nR);
  const rWy = new Float64Array(nR);
  const rWz = new Float64Array(nR);

  // Run 2 smooth substeps so cross-cluster bubble contact never clips, and every contact transfers pigment!
  const substeps = 2;
  const h = dt / substeps;
  const crossStiffness = 78.0 * (0.45 + 0.55 * blend) * Math.min(1.55, input.reorgBoost);
  const swirlStrength = input.swirlPulse * 4.2;
  const centerCohere = (2.8 + 4.8 * blend) * input.reorgBoost;
  const maxMergedR = Math.max(0.8, input.mergedEnvelopeR);

  for (let sub = 0; sub < substeps; sub++) {
    for (let i = 0; i < nL; i++) {
      const s = leftSpheres[i];
      const sx = s.x * lScale;
      const sy = s.y * lScale;
      const sz = s.z * lScale;
      lWx[i] = lRot[0] * sx + lRot[1] * sy + lRot[2] * sz + leftTf.offsetX;
      lWy[i] = lRot[3] * sx + lRot[4] * sy + lRot[5] * sz + leftTf.offsetY;
      lWz[i] = lRot[6] * sx + lRot[7] * sy + lRot[8] * sz + leftTf.offsetZ;
    }

    for (let j = 0; j < nR; j++) {
      const s = rightSpheres[j];
      const sx = s.x * rScale;
      const sy = s.y * rScale;
      const sz = s.z * rScale;
      rWx[j] = rRot[0] * sx + rRot[1] * sy + rRot[2] * sz + rightTf.offsetX;
      rWy[j] = rRot[3] * sx + rRot[4] * sy + rRot[5] * sz + rightTf.offsetY;
      rWz[j] = rRot[6] * sx + rRot[7] * sy + rRot[8] * sz + rightTf.offsetZ;
    }

    // 1. Pairwise cross-cluster soft elastic collisions + real contact pigment absorption!
    for (let i = 0; i < nL; i++) {
      const a = leftSpheres[i];
      const ra = a.baseRadius * a.scale * spacing * lScale;
      const ax = lWx[i];
      const ay = lWy[i];
      const az = lWz[i];

      for (let j = 0; j < nR; j++) {
        const b = rightSpheres[j];
        const rb = b.baseRadius * b.scale * spacing * rScale;
        const dx = rWx[j] - ax;
        const dy = rWy[j] - ay;
        const dz = rWz[j] - az;
        const contactDist = (ra + rb) * 1.18;
        const distSq = dx * dx + dy * dy + dz * dz;

        if (distSq < contactDist * contactDist) {
          const dist = Math.sqrt(distSq);
          // Smooth pigment absorption whenever opposite-cluster bubbles touch or brush against each other
          const contactStrength = Math.max(0, 1.0 - dist / contactDist);
          const absorbDelta = (0.48 + 1.55 * contactStrength) * h;
          if (a.colorAbsorption < 1.0) {
            a.colorAbsorption = Math.min(1.0, a.colorAbsorption + absorbDelta);
          }
          if (b.colorAbsorption < 1.0) {
            b.colorAbsorption = Math.min(1.0, b.colorAbsorption + absorbDelta);
          }

          const minDist = (ra + rb) * 0.9;
          if (dist < minDist) {
            const nx = dist > 1e-5 ? dx / dist : 1;
            const ny = dist > 1e-5 ? dy / dist : 0;
            const nz = dist > 1e-5 ? dz / dist : 0;

            const overlap = minDist - dist;
            const impulse = overlap * crossStiffness * h;
            const corr = overlap * 0.22 * (0.45 + 0.55 * blend);

            // Apply world-space separation back into each cluster's local basis via rot^T
            const lIx = (lRot[0] * -nx + lRot[3] * -ny + lRot[6] * -nz) * invLScale;
            const lIy = (lRot[1] * -nx + lRot[4] * -ny + lRot[7] * -nz) * invLScale;
            const lIz = (lRot[2] * -nx + lRot[5] * -ny + lRot[8] * -nz) * invLScale;
            a.vx += lIx * impulse;
            a.vy += lIy * impulse;
            a.vz += lIz * impulse;
            a.x += lIx * corr;
            a.y += lIy * corr;
            a.z += lIz * corr;

            const rIx = (rRot[0] * nx + rRot[3] * ny + rRot[6] * nz) * invRScale;
            const rIy = (rRot[1] * nx + rRot[4] * ny + rRot[7] * nz) * invRScale;
            const rIz = (rRot[2] * nx + rRot[5] * ny + rRot[8] * nz) * invRScale;
            b.vx += rIx * impulse;
            b.vy += rIy * impulse;
            b.vz += rIz * impulse;
            b.x += rIx * corr;
            b.y += rIy * corr;
            b.z += rIz * corr;
          }
        }
      }
    }

    // 2. Shared magnetic coalescence & balanced 3D yin-yang marble weave — strictly gated per bubble
    // by its own `migrateT` so bubbles still waiting in their home cluster are NEVER yanked early!
    const applySharedField = (
      spheres: PhysicsSphere[],
      wxArr: Float64Array,
      wyArr: Float64Array,
      wzArr: Float64Array,
      rot: readonly [number, number, number, number, number, number, number, number, number],
      invScale: number,
      helixSign: number,
    ) => {
      for (let i = 0; i < spheres.length; i++) {
        const s = spheres[i];
        // Smooth arrival gate [0..1]: activates once this individual bubble reaches the central zone
        const rawGate = Math.max(0, Math.min(1, (s.migrateT - 0.52) / 0.44));
        const arrivedW = rawGate * rawGate * (3 - 2 * rawGate);
        if (arrivedW <= 0.005) continue;

        const wx = wxArr[i];
        const wy = wyArr[i];
        const wz = wzArr[i];
        const r = Math.hypot(wx, wy, wz) + 1e-6;

        // Rapid magnetic pull toward the unified sphere center (swiftly reorganizes after user pokes)
        let wfx = -wx * centerCohere * arrivedW;
        let wfy = -wy * centerCohere * arrivedW;
        let wfz = -wz * centerCohere * arrivedW;

        // Balanced front-facing marble weave: interleaves warm and cool bubbles across the visible front hemisphere
        if (swirlStrength > 0.01) {
          const braidSign = i % 2 === 0 ? 1 : -1;
          const sw = swirlStrength * arrivedW;
          wfx += (-wy * 0.92 + Math.sin(s.phase) * 0.28 * helixSign) * sw;
          wfy += (wx * 0.92 + Math.cos(s.phase) * 0.24 * helixSign) * sw;
          wfz += (braidSign * 0.42 * helixSign + Math.sin(wy * 2.2 + s.phase) * 0.35) * sw;
        }

        // Unified outer spherical cushion keeps the merged mega-sphere silhouette crisp and round
        if (r > maxMergedR * 0.88) {
          const excess = r - maxMergedR * 0.88;
          const wall = excess * 64.0 * arrivedW;
          wfx -= (wx / r) * wall;
          wfy -= (wy / r) * wall;
          wfz -= (wz / r) * wall;
        }

        const lFx = (rot[0] * wfx + rot[3] * wfy + rot[6] * wfz) * invScale;
        const lFy = (rot[1] * wfx + rot[4] * wfy + rot[7] * wfz) * invScale;
        const lFz = (rot[2] * wfx + rot[5] * wfy + rot[8] * wfz) * invScale;

        s.vx += lFx * h;
        s.vy += lFy * h;
        s.vz += lFz * h;
      }
    };

    applySharedField(leftSpheres, lWx, lWy, lWz, lRot, invLScale, 1.0);
    applySharedField(rightSpheres, rWx, rWy, rWz, rRot, invRScale, -1.0);
  }

  // Smooth visual coordinates & absorbed color follow cross-cluster interlocking immediately
  const alpha = 1 - Math.exp(-20.0 * dt);
  const colorAlpha = 1 - Math.exp(-8.0 * dt);
  for (let i = 0; i < nL; i++) {
    const s = leftSpheres[i];
    s.rx += (s.x - s.rx) * alpha;
    s.ry += (s.y - s.ry) * alpha;
    s.rz += (s.z - s.rz) * alpha;
    s.renderColorAbsorption += (s.colorAbsorption - s.renderColorAbsorption) * colorAlpha;
  }
  for (let j = 0; j < nR; j++) {
    const s = rightSpheres[j];
    s.rx += (s.x - s.rx) * alpha;
    s.ry += (s.y - s.ry) * alpha;
    s.rz += (s.z - s.rz) * alpha;
    s.renderColorAbsorption += (s.colorAbsorption - s.renderColorAbsorption) * colorAlpha;
  }
}
