import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMergeKinematics } from './clusterMath';
import {
  ClusterWorldTransform,
  computeRecoilMaterialProfile,
  computeSquashScales,
  createSphereSwarm,
  getSwarmSpec,
  pokeSphereSwarm,
  stepCrossClusterMerge,
  stepSphereSwarm,
} from './spherePhysics';

test('swarm spec produces practically equal mini-ball sizes across both clusters', () => {
  const left = getSwarmSpec('left', 1.0);
  const right = getSwarmSpec('right', 1.0);
  assert.equal(left.count, 48);
  assert.equal(right.count, 54);
  assert.ok(Math.abs(left.sphereRadius - right.sphereRadius) < 0.015);
});

test('all mini-balls within a cluster remain practically identical in size during animation', () => {
  const spec = getSwarmSpec('right', 1.0);
  const spheres = createSphereSwarm(spec);

  for (let frame = 0; frame < 120; frame++) {
    stepSphereSwarm(spheres, 'right', {
      dt: 1 / 60,
      loopTime: 15.5 + frame / 60, // test right through peak surge window
      turbulence: 1.0,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
    });
  }

  let minEffR = Infinity;
  let maxEffR = 0;
  for (const s of spheres) {
    const effR = s.baseRadius * s.scale;
    if (effR < minEffR) minEffR = effR;
    if (effR > maxEffR) maxEffR = effR;
  }

  const ratio = maxEffR / minEffR;
  assert.ok(
    ratio < 1.22,
    `Expected harmonious near-equal mini-ball sizes with organic growth (max/min < 1.22), got ratio=${ratio.toFixed(3)}`,
  );
});

test('macro silhouette stays strictly spherical and solid without abrupt deformations across 240 steps', () => {
  const spec = getSwarmSpec('left', 1.0);
  const spheres = createSphereSwarm(spec);
  const initialPositions = spheres.map((s) => ({ x: s.x, y: s.y, z: s.z }));

  for (let frame = 0; frame < 240; frame++) {
    stepSphereSwarm(spheres, 'left', {
      dt: 1 / 60,
      loopTime: (frame / 60) * 1.5,
      turbulence: 1.0,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
    });
  }

  let innerCount = 0;
  let maxR = 0;
  let totalDisp = 0;
  for (let i = 0; i < spheres.length; i++) {
    const s = spheres[i];
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.z));
    const r = Math.hypot(s.x, s.y, s.z);
    if (r > maxR) maxR = r;
    if (r < 0.5) innerCount++;
    totalDisp += Math.hypot(
      s.x - initialPositions[i].x,
      s.y - initialPositions[i].y,
      s.z - initialPositions[i].z,
    );
  }

  assert.ok(innerCount >= 8, `Expected solid interior spheres (r < 0.5), found ${innerCount}`);
  assert.ok(maxR <= 0.83, `Expected tight spherical envelope (maxR <= 0.83), got maxR=${maxR.toFixed(3)}`);
  assert.ok(
    totalDisp / spheres.length > 0.22,
    `Expected active individual mini-ball convective reorganization (> 0.22), got avg displacement ${(totalDisp / spheres.length).toFixed(3)}`,
  );
});

test('hover pointer smoothly stirs mini-balls without breaking the spherical macro-shape', () => {
  const spec = getSwarmSpec('left', 1.0);
  const baseline = createSphereSwarm(spec);
  const stirred = createSphereSwarm(spec);

  for (let i = 0; i < 20; i++) {
    stepSphereSwarm(baseline, 'left', {
      dt: 1 / 60,
      loopTime: i / 60,
      turbulence: 1.0,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
    });
    stepSphereSwarm(stirred, 'left', {
      dt: 1 / 60,
      loopTime: i / 60,
      turbulence: 1.0,
      spacingFactor: 1.0,
      pointerLocal: { x: 0.25, y: 0.1, z: 0.65 },
      pointerVelocity: { x: 0.7, y: -0.35 },
      pulseStrength: 0,
    });
  }

  let maxDiff = 0;
  let maxStirredR = 0;
  for (let i = 0; i < baseline.length; i++) {
    const diff = Math.hypot(
      stirred[i].x - baseline[i].x,
      stirred[i].y - baseline[i].y,
      stirred[i].z - baseline[i].z,
    );
    if (diff > maxDiff) maxDiff = diff;
    const r = Math.hypot(stirred[i].x, stirred[i].y, stirred[i].z);
    if (r > maxStirredR) maxStirredR = r;
  }

  assert.ok(maxDiff > 0.02, `Expected gentle hover stirring, maxDiff=${maxDiff}`);
  assert.ok(maxStirredR <= 0.83, `Expected spherical form preserved under hover, maxR=${maxStirredR}`);
});

test('computeSquashScales preserves 3D volume while flattening axially and bulging laterally', () => {
  const neutral = computeSquashScales(0);
  assert.equal(neutral.axial, 1);
  assert.equal(neutral.lateral, 1);

  const squashed = computeSquashScales(0.65);
  assert.ok(squashed.axial < 0.7, `Expected visible axial flattening, got ${squashed.axial}`);
  assert.ok(squashed.lateral > 1.15, `Expected lateral bulge, got ${squashed.lateral}`);
  const volume = squashed.axial * squashed.lateral * squashed.lateral;
  assert.ok(Math.abs(volume - 1.0) < 1e-6, `Expected preserved volume=1, got ${volume}`);
});

test('pokeSphereSwarm causes clicked mini-ball to recoil inward, squash, ripple neighbors, and elastically recover', () => {
  const spec = getSwarmSpec('left', 1.0);
  const spheres = createSphereSwarm(spec);

  // Pick the most front-facing (+Z) mini-ball
  let frontIdx = 0;
  for (let i = 1; i < spheres.length; i++) {
    if (spheres[i].z > spheres[frontIdx].z) frontIdx = i;
  }
  const initialZ = spheres[frontIdx].z;

  pokeSphereSwarm(spheres, frontIdx, { x: 0, y: 0, z: -1 }, 1.0);

  // Smooth non-teleporting onset: immediate velocity & spring impulse without jarring 1-frame snap
  assert.ok(spheres[frontIdx].squashVel > 4.0, 'Expected smooth strong squash spring velocity on click');
  assert.ok(spheres[frontIdx].vz < -1.5, 'Expected smooth inward recoil velocity along click axis');

  // Verify neighboring bubbles felt sympathetic organic squash
  const squashedNeighbors = spheres.filter((s, idx) => idx !== frontIdx && s.squashVel > 0.3).length;
  assert.ok(
    squashedNeighbors >= 3,
    `Expected sympathetic organism recoil in nearby bubbles, found ${squashedNeighbors}`,
  );

  // Advance physics 10 frames (~165ms): target mini-ball smoothly compresses deeply and recedes inward
  let peakSquash = spheres[frontIdx].squash;
  for (let f = 0; f < 10; f++) {
    stepSphereSwarm(spheres, 'left', {
      dt: 1 / 60,
      loopTime: f / 60,
      turbulence: 0.4,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
    });
    if (spheres[frontIdx].squash > peakSquash) peakSquash = spheres[frontIdx].squash;
  }
  assert.ok(peakSquash > 0.5, `Expected deep smooth squash peak (> 0.5), got ${peakSquash}`);
  assert.ok(
    spheres[frontIdx].rz < initialZ - 0.12,
    `Expected sustained smooth inward retreat after 10 frames, rz=${spheres[frontIdx].rz} vs initial=${initialZ}`,
  );

  // Advance ~2 seconds: squash and recoilHold should elastically recover close to 0
  for (let f = 0; f < 120; f++) {
    stepSphereSwarm(spheres, 'left', {
      dt: 1 / 60,
      loopTime: (10 + f) / 60,
      turbulence: 0.4,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
    });
  }
  assert.ok(
    Math.abs(spheres[frontIdx].renderSquash) < 0.04 && spheres[frontIdx].recoilHold < 0.03,
    `Expected elastic recovery after 2s, renderSquash=${spheres[frontIdx].renderSquash}, recoilHold=${spheres[frontIdx].recoilHold}`,
  );
});

test('recoilElasticity continuum shifts cleanly from slow overdamped viscous gel (0) to snappy bouncy elastic (1)', () => {
  const viscousProfile = computeRecoilMaterialProfile(0.0);
  const elasticProfile = computeRecoilMaterialProfile(1.0);

  assert.ok(elasticProfile.springStiffness > viscousProfile.springStiffness * 2.5);
  assert.ok(viscousProfile.springDamping > elasticProfile.springDamping * 2.0);
  assert.ok(elasticProfile.holdDecay > viscousProfile.holdDecay * 2.5);

  const spec = getSwarmSpec('left', 1.0);
  const viscousSwarm = createSphereSwarm(spec);
  const elasticSwarm = createSphereSwarm(spec);

  let frontIdx = 0;
  for (let i = 1; i < viscousSwarm.length; i++) {
    if (viscousSwarm[i].z > viscousSwarm[frontIdx].z) frontIdx = i;
  }

  pokeSphereSwarm(viscousSwarm, frontIdx, { x: 0, y: 0, z: -1 }, 1.0, 0.0);
  pokeSphereSwarm(elasticSwarm, frontIdx, { x: 0, y: 0, z: -1 }, 1.0, 1.0);

  let minElasticSquash = Infinity;
  let minViscousSquash = Infinity;
  let viscousHoldAtHalfSec = 0;
  let elasticHoldAtHalfSec = 0;

  for (let f = 0; f < 60; f++) {
    stepSphereSwarm(viscousSwarm, 'left', {
      dt: 1 / 60,
      loopTime: f / 60,
      turbulence: 0.3,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
      recoilElasticity: 0.0,
    });
    stepSphereSwarm(elasticSwarm, 'left', {
      dt: 1 / 60,
      loopTime: f / 60,
      turbulence: 0.3,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
      recoilElasticity: 1.0,
    });

    if (elasticSwarm[frontIdx].squash < minElasticSquash) {
      minElasticSquash = elasticSwarm[frontIdx].squash;
    }
    if (viscousSwarm[frontIdx].squash < minViscousSquash) {
      minViscousSquash = viscousSwarm[frontIdx].squash;
    }
    if (f === 30) {
      viscousHoldAtHalfSec = viscousSwarm[frontIdx].recoilHold;
      elasticHoldAtHalfSec = elasticSwarm[frontIdx].recoilHold;
    }
  }

  assert.ok(
    viscousHoldAtHalfSec > elasticHoldAtHalfSec * 3.0,
    `Expected viscous gel to hold indentation much longer than elastic (viscous=${viscousHoldAtHalfSec.toFixed(3)}, elastic=${elasticHoldAtHalfSec.toFixed(3)})`,
  );
  assert.ok(
    minElasticSquash < -0.02 && minViscousSquash >= -0.015,
    `Expected elastic rebound overshoot (< -0.02) and overdamped viscous recovery (>= -0.015), got elastic=${minElasticSquash.toFixed(3)}, viscous=${minViscousSquash.toFixed(3)}`,
  );
});

test('staggered streaming merge moves right bubbles first, draws left bubbles behind, absorbs pigment on contact, and reorganizes mid-merge pokes', () => {
  const left = createSphereSwarm(getSwarmSpec('left', 1.0));
  const right = createSphereSwarm(getSwarmSpec('right', 1.0));
  const identityRot = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

  let pokedIdx = 0;
  for (let i = 1; i < left.length; i++) {
    if (left[i].z > left[pokedIdx].z) pokedIdx = i;
  }

  let sawMidMergeSquash = false;
  let rightLedEarly = false;
  const sepX = 1.31;
  const totalSteps = 240; // simulated full 7-second merge progression
  for (let step = 0; step < totalSteps; step++) {
    const progress = (step + 1) / totalSteps;
    const kin = evaluateMergeKinematics(progress);
    const dt = 1 / 60;

    if (step === 80) {
      pokeSphereSwarm(left, pokedIdx, { x: 0, y: 0, z: -1 }, 1.05, 0.55);
    }

    const leftStay = left.filter((s) => s.migrateT < 0.35).length / left.length;
    const rightStay = right.filter((s) => s.migrateT < 0.35).length / right.length;
    const centerFill =
      (left.filter((s) => s.migrateT > 0.62).length + right.filter((s) => s.migrateT > 0.62).length) /
      (left.length + right.length);

    stepSphereSwarm(left, 'left', {
      dt,
      loopTime: step * dt,
      turbulence: 1.0,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
      envelopeScale: kin.envelopeScale,
      reorgBoost: kin.reorgBoost,
      mergeProgress: progress,
      homeOffsetLocal: { x: 0, y: 0, z: 0 },
      sharedOffsetLocal: { x: sepX / 1.08, y: 0, z: 0 },
      homeRemainingRatio: leftStay,
      centerFillRatio: centerFill,
    });
    stepSphereSwarm(right, 'right', {
      dt,
      loopTime: step * dt,
      turbulence: 1.0,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
      envelopeScale: kin.envelopeScale,
      reorgBoost: kin.reorgBoost,
      mergeProgress: progress,
      homeOffsetLocal: { x: 0, y: 0, z: 0 },
      sharedOffsetLocal: { x: -sepX / 1.08, y: 0, z: 0 },
      homeRemainingRatio: rightStay,
      centerFillRatio: centerFill,
    });

    if (step === 55) {
      // Early (~23% progress): right cluster should have migrated noticeably further than left cluster
      const avgRightMig = right.reduce((acc, s) => acc + s.migrateT, 0) / right.length;
      const avgLeftMig = left.reduce((acc, s) => acc + s.migrateT, 0) / left.length;
      rightLedEarly = avgRightMig > avgLeftMig + 0.08;
    }

    if (step >= 83 && step <= 102 && left[pokedIdx].squash > 0.3) {
      sawMidMergeSquash = true;
    }

    const leftTf: ClusterWorldTransform = {
      offsetX: -sepX,
      offsetY: 0,
      offsetZ: 0,
      rot: identityRot,
      scale: 1.08,
    };
    const rightTf: ClusterWorldTransform = {
      offsetX: sepX,
      offsetY: 0,
      offsetZ: 0,
      rot: identityRot,
      scale: 1.08,
    };

    stepCrossClusterMerge(left, right, leftTf, rightTf, {
      dt,
      blendFactor: Math.max(0.25, kin.blendFactor),
      swirlPulse: kin.swirlPulse,
      reorgBoost: kin.reorgBoost,
      spacingFactor: 1.0,
      mergedEnvelopeR: 0.875 * 1.08 * kin.envelopeScale,
    });
  }

  assert.ok(rightLedEarly, 'Expected right-side bubbles to begin streaming into the center ahead of left-side bubbles');
  assert.ok(sawMidMergeSquash, 'Expected user poke to still recoil and squish mini-ball mid-merge');

  // Verify world-space convergence around shared center (0,0,0) AND real contact color absorption
  let maxWorldR = 0;
  let absorbedLeft = 0;
  let absorbedRight = 0;
  for (const s of left) {
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.z));
    const wx = s.x * 1.08 - sepX;
    const wy = s.y * 1.08;
    const wz = s.z * 1.08;
    const r = Math.hypot(wx, wy, wz);
    if (r > maxWorldR) maxWorldR = r;
    if (s.colorAbsorption > 0.2) absorbedLeft++;
  }
  for (const s of right) {
    assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.z));
    const wx = s.x * 1.08 + sepX;
    const wy = s.y * 1.08;
    const wz = s.z * 1.08;
    const r = Math.hypot(wx, wy, wz);
    if (r > maxWorldR) maxWorldR = r;
    if (s.colorAbsorption > 0.2) absorbedRight++;
  }

  assert.ok(
    maxWorldR < 1.38,
    `Expected all 102 streaming bubbles to converge cleanly into the central sphere (< 1.38), got maxWorldR=${maxWorldR.toFixed(3)}`,
  );
  assert.ok(
    absorbedLeft >= 15 && absorbedRight >= 15,
    `Expected substantial cross-cluster pigment absorption on contact (left=${absorbedLeft}, right=${absorbedRight})`,
  );
  assert.ok(
    Math.abs(left[pokedIdx].squash) < 0.08,
    `Expected mid-merge poked sphere to rapidly reorganize by fusion end, squash=${left[pokedIdx].squash.toFixed(3)}`,
  );
});
