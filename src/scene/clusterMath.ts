export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export type ClusterSide = 'left' | 'right';

export interface SimulationParams {
  /** Playback speed multiplier (0.25 - 2.5) */
  speed: number;
  /** Bubble density multiplier (0.6 - 1.4) */
  density: number;
  /** Organic expansion / spacing multiplier (0.0 - 1.6) */
  elongation: number;
  /** Organic wave & surge amplitude (0.0 - 2.0, default 1.0) */
  turbulence: number;
  /** Click-recoil material continuum: 0.0 = thick viscous gel, 0.5 = organic, 1.0 = snappy elastic */
  recoilElasticity: number;
  /** Microphone reactivity sensitivity multiplier (0.4 - 2.0, default 1.0) */
  audioSensitivity: number;
  /** Swap the Z-depth color spectrum between left and right clusters */
  invertedSpectrum: boolean;
}

export const DEFAULT_SIMULATION_PARAMS: SimulationParams = {
  speed: 1.0,
  density: 1.0,
  elongation: 1.0,
  turbulence: 1.0,
  recoilElasticity: 0.5,
  audioSensitivity: 1.0,
  invertedSpectrum: false,
};

/** Exact loop duration matching the 16.5-second reference video (396 frames @ 24fps) */
export const LOOP_DURATION_SECONDS = 16.5;

/** Warm blush-cream background hex sampled directly from the reference video */
export const CANVAS_BG_HEX = '#f7e8df';

/**
 * Exact 7-stop Z-depth color ramp sampled from the reference video.
 * t = 0.0 -> deepest back on left cluster (lime green), front-most on right cluster.
 * t = 1.0 -> front-most on left cluster (lemon yellow), deepest back on right cluster.
 */
export interface ColorStop {
  t: number;
  hex: string;
  rgb: [number, number, number];
}

export const DEPTH_COLOR_STOPS: readonly ColorStop[] = [
  { t: 0.0, hex: '#9eff7c', rgb: [0.62, 1.0, 0.486] },
  { t: 0.15, hex: '#5cd8be', rgb: [0.361, 0.847, 0.745] },
  { t: 0.27, hex: '#2f98f2', rgb: [0.184, 0.596, 0.949] },
  { t: 0.55, hex: '#2f98f2', rgb: [0.184, 0.596, 0.949] },
  { t: 0.64, hex: '#a474e8', rgb: [0.643, 0.455, 0.91] },
  { t: 0.74, hex: '#f66ab2', rgb: [0.965, 0.416, 0.698] },
  { t: 0.87, hex: '#f9ae62', rgb: [0.976, 0.682, 0.384] },
  { t: 1.0, hex: '#f7e131', rgb: [0.969, 0.882, 0.192] },
] as const;

export function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * Generates the 32 unit directions of a Pentakis Dodecahedron / Icosahedron+Dodecahedron dual.
 * This yields exact 5-fold pentagonal symmetry around every primary vertex (1 center + 5 ring + 10 equator),
 * matching the iconic floral-rosette geometry of the left cluster in the reference video.
 */
export function generateIcosaDualDirections(): Vec3[] {
  const phi = (1 + Math.sqrt(5)) / 2;
  const dirs: Vec3[] = [];

  // 12 vertices of a regular icosahedron
  const icoVerts: [number, number, number][] = [
    [-1, phi, 0],
    [1, phi, 0],
    [-1, -phi, 0],
    [1, -phi, 0],
    [0, -1, phi],
    [0, 1, phi],
    [0, -1, -phi],
    [0, 1, -phi],
    [phi, 0, -1],
    [phi, 0, 1],
    [-phi, 0, -1],
    [-phi, 0, 1],
  ];

  // 20 vertices of the dual dodecahedron (face centers of the icosahedron)
  const invPhi = 1 / phi;
  const dodecaVerts: [number, number, number][] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        dodecaVerts.push([sx, sy, sz]);
      }
    }
  }
  for (const s1 of [-1, 1]) {
    for (const s2 of [-1, 1]) {
      dodecaVerts.push([0, s1 * invPhi, s2 * phi]);
      dodecaVerts.push([s1 * invPhi, s2 * phi, 0]);
      dodecaVerts.push([s1 * phi, 0, s2 * invPhi]);
    }
  }

  for (const [x, y, z] of [...icoVerts, ...dodecaVerts]) {
    dirs.push(normalizeVec3({ x, y, z }));
  }

  // Align one 5-fold icosahedron vertex directly toward +Z so at t=0 we immediately see
  // the signature yellow central cap ringed by 5 peach/pink caps.
  const targetVertex = normalizeVec3({ x: 0, y: 1, z: phi });
  const angle = Math.atan2(targetVertex.y, targetVertex.z);
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  return dirs.map((d) => ({
    x: d.x,
    y: d.y * cosA - d.z * sinA,
    z: d.y * sinA + d.z * cosA,
  }));
}

/**
 * Generates N evenly distributed unit vectors on the sphere via the Golden Angle Fibonacci spiral.
 */
export function generateFibonacciDirections(count: number): Vec3[] {
  const safeCount = Math.max(12, Math.round(count));
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const dirs: Vec3[] = [];

  for (let i = 0; i < safeCount; i++) {
    const y = 1 - ((i + 0.5) / safeCount) * 2;
    const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    dirs.push(
      normalizeVec3({
        x: Math.cos(theta) * radiusAtY,
        y,
        z: Math.sin(theta) * radiusAtY,
      }),
    );
  }

  return dirs;
}

/**
 * Returns the capsule direction vectors for either cluster at a given density multiplier.
 */
export function buildClusterDirections(side: ClusterSide, density: number): Vec3[] {
  const clampedDensity = Math.max(0.55, Math.min(1.5, density));
  if (side === 'left') {
    if (Math.abs(clampedDensity - 1.0) < 0.04) {
      return generateIcosaDualDirections();
    }
    return generateFibonacciDirections(Math.round(32 * clampedDensity));
  }
  return generateFibonacciDirections(Math.round(38 * clampedDensity));
}

/**
 * Wraps any elapsed time into [0, LOOP_DURATION_SECONDS).
 */
export function wrapLoopTime(timeSeconds: number): number {
  const m = timeSeconds % LOOP_DURATION_SECONDS;
  return m < 0 ? m + LOOP_DURATION_SECONDS : m;
}

/**
 * Computes the smooth, periodic kinetic surge envelope in [0, 1].
 * Mirrors the video choreography:
 * - 0.0s - 3.2s: active playful settling
 * - 3.5s - 13.8s: calm, hypnotic rhythmic breathing & slow rotation
 * - 14.0s - 16.5s: energetic wave surge / capsule tilt burst looping smoothly into 0.0s
 */
export function evaluateSurgeEnvelope(timeSeconds: number): number {
  const u = wrapLoopTime(timeSeconds) / LOOP_DURATION_SECONDS;
  // Circular distance to the surge peak at u = 0.96 (15.84s)
  let dist = Math.abs(u - 0.96);
  if (dist > 0.5) dist = 1.0 - dist;
  // Smooth Gaussian-like periodic bump
  const sigma = 0.11;
  const surge = Math.exp(-(dist * dist) / (2 * sigma * sigma));
  return Math.max(0, Math.min(1, surge));
}

export type ChoreographyPhase = 'assentamento' | 'orbita' | 'pulso';

export function getChoreographyPhase(timeSeconds: number): ChoreographyPhase {
  const t = wrapLoopTime(timeSeconds);
  if (t < 3.5) return 'assentamento';
  if (t < 13.8) return 'orbita';
  return 'pulso';
}

export interface ClusterRotationState {
  rx: number;
  ry: number;
  rz: number;
  breatheScale: number;
}

/**
 * Evaluates seamless periodic cluster-level rotation and global breathing over the 16.5s loop.
 * Uses integer multiples of 2*PI*u so t=0 and t=16.5 match with exact C-infinity continuity.
 */
export function evaluateClusterMotion(
  side: ClusterSide,
  timeSeconds: number,
  turbulence: number,
): ClusterRotationState {
  const u = wrapLoopTime(timeSeconds) / LOOP_DURATION_SECONDS;
  const tau = Math.PI * 2;
  const theta = tau * u;
  const surge = evaluateSurgeEnvelope(timeSeconds);
  const turb = Math.max(0, Math.min(2, turbulence));

  if (side === 'left') {
    const rx =
      0.22 * Math.sin(theta) +
      0.12 * Math.sin(2 * theta + 0.5) +
      0.24 * surge * turb * Math.sin(3 * theta);
    const ry =
      theta * 1.0 +
      0.16 * Math.sin(theta - 0.3) +
      0.28 * surge * turb * Math.sin(2 * theta);
    const rz = 0.14 * Math.cos(theta) + 0.1 * Math.sin(3 * theta);
    const breatheScale = 1.0 + 0.018 * Math.sin(4 * theta) + 0.022 * surge * turb;
    return { rx, ry, rz, breatheScale };
  }

  // Right cluster: livelier counter-rotation & harmonic precession
  const rx =
    -0.28 * Math.cos(theta + 0.3) +
    0.18 * Math.sin(3 * theta) -
    0.26 * surge * turb * Math.cos(2 * theta);
  const ry =
    -theta * 1.0 -
    0.22 * Math.sin(2 * theta + 0.8) -
    0.34 * surge * turb * Math.sin(3 * theta);
  const rz = -0.18 * Math.sin(2 * theta) + 0.12 * Math.cos(3 * theta);
  const breatheScale = 1.0 + 0.022 * Math.cos(4 * theta + 0.7) + 0.028 * surge * turb;
  return { rx, ry, rz, breatheScale };
}

export interface CapsuleKinematics {
  /** Radial offset from cluster center along capsule axis */
  radialDistance: number;
  /** Lateral thickness multiplier (X/Z local scale) */
  radiusScale: number;
  /** Radial length multiplier (Y local scale along capsule axis) */
  lengthScale: number;
  /** Subtle tangential tilt offsets for organic wobble during surge/pulse */
  tiltX: number;
  tiltZ: number;
}

/**
 * Evaluates per-capsule organic radial oscillation, squash-and-stretch, and tilt.
 * Strictly periodic over LOOP_DURATION_SECONDS and tuned to preserve a plump, compact spherical silhouette.
 */
export function evaluateCapsuleKinematics(
  side: ClusterSide,
  dir: Vec3,
  index: number,
  timeSeconds: number,
  elongation: number,
  turbulence: number,
  clickPulseStrength: number,
): CapsuleKinematics {
  const u = wrapLoopTime(timeSeconds) / LOOP_DURATION_SECONDS;
  const tau = Math.PI * 2;
  const theta = tau * u;
  const surge = evaluateSurgeEnvelope(timeSeconds);
  const turb = Math.max(0, Math.min(2, turbulence));
  const elong = Math.max(0, Math.min(1.6, elongation));

  const phaseOffset = side === 'left' ? 0.0 : 1.7;
  const spatialPhase = dir.x * 2.5 + dir.y * 2.1 - dir.z * 2.3 + index * 0.19;

  // Smooth traveling harmonic ripple around the sphere
  const calmWave = Math.sin(3 * theta + spatialPhase + phaseOffset);
  const fastWave = Math.cos(5 * theta - spatialPhase * 1.25 + phaseOffset);

  const waveAmp = (side === 'left' ? 0.036 : 0.046) * (0.6 + 1.35 * surge) * turb;
  const pulseBoost = clickPulseStrength * 0.14 * Math.sin(spatialPhase * 1.15 + clickPulseStrength * 6.0);

  // Hollow virus-shell radial seating so capsules leave clean breathing windows revealing the interior/back layer
  const baseRadius = side === 'left' ? 0.72 : 0.73;
  const radialDistance = baseRadius + calmWave * waveAmp + fastWave * waveAmp * 0.35 + pulseBoost;

  // Gentle breathing on capsule radius
  const radiusScale =
    1.0 +
    0.036 * fastWave * (0.45 + surge) * turb +
    clickPulseStrength * 0.07;

  // Elongation controls capsule length: 0 -> pure spheres, 1 -> reference stubby virus capsules
  const baseLength = 0.72 + 0.28 * elong;
  const lengthScale = Math.max(
    0.58,
    baseLength * (1.0 + 0.07 * calmWave * (0.35 + 1.1 * surge) * turb + clickPulseStrength * 0.12),
  );

  // Restraint on tilt keeps the silhouette circular during calm orbit, blooming subtly in the 14-16.5s surge
  const tiltAmp = (side === 'left' ? 0.075 : 0.115) * (0.14 + 1.15 * surge) * turb + clickPulseStrength * 0.15;
  const tiltX = Math.sin(4 * theta + spatialPhase) * tiltAmp;
  const tiltZ = Math.cos(4 * theta - spatialPhase * 0.9) * tiltAmp;

  return {
    radialDistance,
    radiusScale,
    lengthScale,
    tiltX,
    tiltZ,
  };
}

/**
 * Pure TypeScript reference implementation of the 7-stop Z-depth color ramp used in the GLSL shader.
 * @param normalizedDepth Z coordinate mapped to [0, 1] where 0 = back-most and 1 = front-most
 * @param polarity 0 = left cluster (lime -> blue -> pink -> yellow), 1 = right cluster (yellow -> pink -> blue -> lime)
 */
export function sampleDepthColor(normalizedDepth: number, polarity: number): RGB {
  const clampedZ = Math.max(0, Math.min(1, normalizedDepth));
  const p = Math.max(0, Math.min(1, polarity));
  const t = clampedZ * (1 - p) + (1 - clampedZ) * p;

  for (let i = 0; i < DEPTH_COLOR_STOPS.length - 1; i++) {
    const a = DEPTH_COLOR_STOPS[i];
    const b = DEPTH_COLOR_STOPS[i + 1];
    if (t >= a.t && t <= b.t) {
      const localT = (t - a.t) / (b.t - a.t);
      // Smooth cubic Hermite interpolation for lush velvety gradient transitions
      const s = localT * localT * (3 - 2 * localT);
      return {
        r: a.rgb[0] + (b.rgb[0] - a.rgb[0]) * s,
        g: a.rgb[1] + (b.rgb[1] - a.rgb[1]) * s,
        b: a.rgb[2] + (b.rgb[2] - a.rgb[2]) * s,
      };
    }
  }

  const last = DEPTH_COLOR_STOPS[DEPTH_COLOR_STOPS.length - 1];
  return { r: last.rgb[0], g: last.rgb[1], b: last.rgb[2] };
}

/**
 * Pure TypeScript mirror of the vertex-shader spherical membrane compression.
 * Keeps interior points untouched below `rSoft` and smoothly flattens protruding bubble
 * surfaces against the outer spherical silhouette `rMax` without ever breaking the sphere contour.
 */
export function compressToSphericalEnvelope(
  distance: number,
  rSoft = 0.78,
  rMax = 0.99,
): number {
  if (distance <= rSoft) return Math.max(0, distance);
  const span = Math.max(1e-4, rMax - rSoft);
  const excess = distance - rSoft;
  const e = Math.exp((-2 * excess) / span);
  const softTanh = (1 - e) / (1 + e);
  return rSoft + span * softTanh;
}

/** Exact duration (in seconds) of the organic two-sphere fusion animation */
export const MERGE_DURATION_SECONDS = 7.0;

/** Smooth separation return duration (in seconds) when splitting back apart */
export const SEPARATE_DURATION_SECONDS = 2.2;

export interface MergeKinematics {
  /** Normalized progress [0..1] over the 7-second fusion */
  progress: number;
  /** Cluster center horizontal separation multiplier [1 = separated .. 0 = fully coaxial] */
  separationFactor: number;
  /** Cross-cluster bubble interlocking & shared-envelope blend [0..1] */
  blendFactor: number;
  /** Graceful chromatic swirl pulse that peaks during coalescence [0..1] */
  swirlPulse: number;
  /** Envelope radius scale multiplier [1.0 -> 1.23] to fit all 102 merged bubbles smoothly */
  envelopeScale: number;
  /** Rapid reorganization gain while merging so user pokes/stirs swiftly re-converge */
  reorgBoost: number;
  /** Subtle satisfying camera zoom-in factor [1.0 -> 0.93] as clusters unite */
  cameraZoomOffset: number;
}

function smootherstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Evaluates the 7-second organic fusion choreography from normalized progress `u` in [0, 1].
 * - 0.00..0.24 (0-1.7s): magnetic pull begins, clusters lean inward
 * - 0.24..0.64 (1.7-4.5s): first contact, cellular interlocking & swirling weave
 * - 0.64..0.90 (4.5-6.3s): coaxial convergence into one unified dual-spectrum mega-sphere
 * - 0.90..1.00 (6.3-7.0s): harmonic elastic settle into a crisp unified sphere
 */
export function evaluateMergeKinematics(progress: number): MergeKinematics {
  const p = Math.max(0, Math.min(1, progress));

  // Smooth C2 approach curve with gentle magnetic acceleration and soft landing at center
  const approach = smootherstep(0.03, 0.86, p);
  // Subtle harmonic breathing settle in the final 1.2s
  const settleBreath =
    Math.sin(Math.max(0, p - 0.82) / 0.18 * Math.PI) * 0.025 * (p > 0.82 && p < 1 ? 1 : 0);

  const separationFactor = Math.max(0, 1.0 - approach);
  const blendFactor = smootherstep(0.18, 0.92, p);

  // Chromatic swirl peaks smoothly during mid-merge interlocking (p ~ 0.56) and settles gently at p = 1
  const swirlRise = smootherstep(0.18, 0.52, p);
  const swirlFall = 1.0 - smootherstep(0.66, 0.98, p);
  const swirlPulse = swirlRise * swirlFall;

  // Volume-conserving smooth envelope expansion (1.0 -> 1.255 ~= cbrt(2)) plus tiny celebratory breath at lock-in
  const envelopeScale = 1.0 + 0.255 * smootherstep(0.24, 0.94, p) + settleBreath;

  // Elevated reorganization energy during active merge (0 < p < 1) so user pokes rapidly rejoin
  const activeMergeWindow = p > 0.005 && p < 0.995 ? Math.sin(p * Math.PI) : 0;
  const reorgBoost = 1.0 + 1.35 * activeMergeWindow;

  // Subtle camera zoom-in (~6.5%) to frame the unified living mega-sphere majestically
  const cameraZoomOffset = 1.0 - 0.065 * smootherstep(0.15, 0.95, p);

  return {
    progress: p,
    separationFactor,
    blendFactor,
    swirlPulse,
    envelopeScale,
    reorgBoost,
    cameraZoomOffset,
  };
}

export interface BubbleMigrationState {
  /** Normalized individual migration progress [0 = in home cluster .. 1 = arrived in central sphere] */
  t: number;
  /** Smooth transit arc lift [0 at endpoints .. 1 at mid-flight] */
  arcLift: number;
}

/**
 * Computes each mini-ball's deterministic staggered migration start time in [0, 0.62].
 * Right-side bubbles start streaming toward the center first (0.00..0.46), and as they flow
 * inward, left-side bubbles progressively detach and stream in behind them (0.14..0.60).
 */
export function computeBubbleMigrationStart(
  side: ClusterSide,
  normX: number,
  phase: number,
): number {
  const clampedX = Math.max(-1, Math.min(1, normX));
  // Inner-facing bubbles (closer to the center gap) peel off earlier than far outer bubbles
  const innerOrder = side === 'right' ? (clampedX + 1) * 0.5 : (1 - clampedX) * 0.5;
  const organicJitter = Math.sin(phase * 3.17) * 0.045;

  if (side === 'right') {
    return Math.max(0.0, Math.min(0.48, innerOrder * 0.42 + organicJitter));
  }
  return Math.max(0.11, Math.min(0.60, 0.14 + innerOrder * 0.42 + organicJitter));
}

/**
 * Evaluates a single mini-ball's smooth C2 streaming migration into the central sphere
 * over the 7-second fusion window.
 */
export function evaluateBubbleMigration(
  migrateStart: number,
  mergeProgress: number,
): BubbleMigrationState {
  const p = Math.max(0, Math.min(1, mergeProgress));
  if (p <= 0.0001) return { t: 0, arcLift: 0 };
  if (p >= 0.9999) return { t: 1, arcLift: 0 };

  const span = 0.36;
  const t = smootherstep(migrateStart, Math.min(0.97, migrateStart + span), p);
  const arcLift = Math.sin(t * Math.PI);
  return { t, arcLift };
}


