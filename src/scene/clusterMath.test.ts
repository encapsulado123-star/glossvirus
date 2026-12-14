import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOOP_DURATION_SECONDS,
  MERGE_DURATION_SECONDS,
  buildClusterDirections,
  compressToSphericalEnvelope,
  computeBubbleMigrationStart,
  evaluateBubbleMigration,
  evaluateCapsuleKinematics,
  evaluateClusterMotion,
  evaluateMergeKinematics,
  evaluateSurgeEnvelope,
  generateFibonacciDirections,
  generateIcosaDualDirections,
  getChoreographyPhase,
  sampleDepthColor,
  wrapLoopTime,
} from './clusterMath';

test('icosahedral dual lattice produces 32 normalized directions with a +Z aligned crown vertex', () => {
  const dirs = generateIcosaDualDirections();
  assert.equal(dirs.length, 32);

  let hasFrontCrown = false;
  for (const d of dirs) {
    const len = Math.hypot(d.x, d.y, d.z);
    assert.ok(Math.abs(len - 1) < 1e-6, `Expected unit length, got ${len}`);
    if (d.z > 0.999) {
      hasFrontCrown = true;
    }
  }
  assert.ok(hasFrontCrown, 'Expected one 5-fold vertex aligned toward +Z');
});

test('cluster direction builders scale cleanly with density and return distinct left/right counts by default', () => {
  const leftDefault = buildClusterDirections('left', 1.0);
  const rightDefault = buildClusterDirections('right', 1.0);
  assert.equal(leftDefault.length, 32);
  assert.equal(rightDefault.length, 38);

  const sparse = generateFibonacciDirections(18);
  assert.equal(sparse.length, 18);
  for (const d of sparse) {
    assert.ok(Math.abs(Math.hypot(d.x, d.y, d.z) - 1) < 1e-6);
  }
});

test('16.5s choreography loop is strictly seamless across loop boundary t=0 and t=16.5', () => {
  assert.equal(wrapLoopTime(0), 0);
  assert.equal(wrapLoopTime(LOOP_DURATION_SECONDS), 0);
  assert.ok(Math.abs(wrapLoopTime(-1.5) - 15.0) < 1e-6);

  const surgeStart = evaluateSurgeEnvelope(0);
  const surgeEnd = evaluateSurgeEnvelope(LOOP_DURATION_SECONDS);
  assert.ok(Math.abs(surgeStart - surgeEnd) < 1e-6);

  // Calm midpoint should have much lower surge than peak around 15.8s
  const surgeCalm = evaluateSurgeEnvelope(8.2);
  const surgePeak = evaluateSurgeEnvelope(15.84);
  assert.ok(surgePeak > 0.95);
  assert.ok(surgeCalm < 0.05);

  const dir = { x: 0.4, y: 0.6, z: 0.6928 };
  const k0 = evaluateCapsuleKinematics('right', dir, 4, 0, 1.0, 1.0, 0);
  const kEnd = evaluateCapsuleKinematics('right', dir, 4, LOOP_DURATION_SECONDS, 1.0, 1.0, 0);
  assert.ok(Math.abs(k0.radialDistance - kEnd.radialDistance) < 1e-6);
  assert.ok(Math.abs(k0.lengthScale - kEnd.lengthScale) < 1e-6);
  assert.ok(Math.abs(k0.tiltX - kEnd.tiltX) < 1e-6);

  // Left and right cluster rotations counter-rotate along Y
  const mLeft = evaluateClusterMotion('left', 5.0, 1.0);
  const mRight = evaluateClusterMotion('right', 5.0, 1.0);
  assert.ok(mLeft.ry > 0);
  assert.ok(mRight.ry < 0);
});

test('choreography phase helper classifies the three video phases accurately', () => {
  assert.equal(getChoreographyPhase(1.2), 'assentamento');
  assert.equal(getChoreographyPhase(8.5), 'orbita');
  assert.equal(getChoreographyPhase(15.6), 'pulso');
});

test('7-stop depth color ramp maps front/back polarities accurately for left and right clusters', () => {
  // Left cluster (polarity = 0): front = yellow, back = lime
  const leftFront = sampleDepthColor(1.0, 0.0);
  const leftBack = sampleDepthColor(0.0, 0.0);
  assert.ok(leftFront.r > 0.9 && leftFront.g > 0.8 && leftFront.b < 0.25, 'Left front should be bright yellow');
  assert.ok(leftBack.g > 0.9 && leftBack.r > 0.5 && leftBack.b < 0.55, 'Left back should be bright lime');

  // Right cluster (polarity = 1): front = lime, back = yellow
  const rightFront = sampleDepthColor(1.0, 1.0);
  const rightBack = sampleDepthColor(0.0, 1.0);
  assert.ok(Math.abs(rightFront.r - leftBack.r) < 1e-6);
  assert.ok(Math.abs(rightFront.g - leftBack.g) < 1e-6);
  assert.ok(Math.abs(rightBack.r - leftFront.r) < 1e-6);
  assert.ok(Math.abs(rightBack.g - leftFront.g) < 1e-6);

  // Mid-depth equator should sit near vibrant sky blue on both polarities
  const leftMid = sampleDepthColor(0.44, 0.0);
  assert.ok(leftMid.b > 0.85 && leftMid.r < 0.3, 'Equator should be vibrant cerulean blue');
});

test('spherical silhouette envelope flattening keeps interior intact and caps protruding vertices below rMax', () => {
  assert.equal(compressToSphericalEnvelope(0.5, 0.78, 0.99), 0.5);
  assert.equal(compressToSphericalEnvelope(0.78, 0.78, 0.99), 0.78);

  const mid = compressToSphericalEnvelope(0.95, 0.78, 0.99);
  const far = compressToSphericalEnvelope(1.35, 0.78, 0.99);
  assert.ok(mid > 0.78 && mid < 0.99);
  assert.ok(far > mid && far < 0.99, `Expected strict spherical cap < 0.99, got ${far}`);
});

test('evaluateMergeKinematics choreographs a smooth 7-second approach, swirl, expansion, and rapid reorganization boost', () => {
  assert.equal(MERGE_DURATION_SECONDS, 7.0);

  const start = evaluateMergeKinematics(0);
  const mid = evaluateMergeKinematics(0.5);
  const end = evaluateMergeKinematics(1);

  assert.equal(start.separationFactor, 1);
  assert.equal(start.blendFactor, 0);
  assert.equal(start.envelopeScale, 1);
  assert.equal(start.reorgBoost, 1);

  // Mid-merge should be converging, swirling, and boosting rapid reorganization after user pokes
  assert.ok(mid.separationFactor > 0.25 && mid.separationFactor < 0.75);
  assert.ok(mid.blendFactor > 0.2 && mid.blendFactor < 0.8);
  assert.ok(mid.swirlPulse > 0.65, `Expected strong mid-merge swirl pulse, got ${mid.swirlPulse}`);
  assert.ok(mid.reorgBoost > 2.0, `Expected elevated reorgBoost during active merge, got ${mid.reorgBoost}`);

  // Completed merge should be fully coaxial with expanded unified spherical envelope and settled swirl
  assert.equal(end.separationFactor, 0);
  assert.equal(end.blendFactor, 1);
  assert.ok(Math.abs(end.envelopeScale - 1.255) < 0.01);
  assert.equal(end.swirlPulse, 0);
  assert.equal(end.reorgBoost, 1);
  assert.ok(end.cameraZoomOffset < 0.95);
});

test('staggered bubble migration starts on the right side first and progressively draws the left side into the center', () => {
  const rightInnerStart = computeBubbleMigrationStart('right', -0.8, 0.5);
  const rightOuterStart = computeBubbleMigrationStart('right', 0.8, 0.5);
  const leftInnerStart = computeBubbleMigrationStart('left', 0.8, 0.5);
  const leftOuterStart = computeBubbleMigrationStart('left', -0.8, 0.5);

  // Inner bubbles leave before outer bubbles, and right side leads left side
  assert.ok(rightInnerStart < rightOuterStart);
  assert.ok(leftInnerStart < leftOuterStart);
  assert.ok(rightInnerStart < leftInnerStart, `Expected right to lead left (${rightInnerStart} < ${leftInnerStart})`);

  // Early in fusion (p = 0.22): right inner bubble is already smoothly in transit, while left outer hasn't left yet
  const rightEarly = evaluateBubbleMigration(rightInnerStart, 0.22);
  const leftOuterEarly = evaluateBubbleMigration(leftOuterStart, 0.22);
  assert.ok(rightEarly.t > 0.2 && rightEarly.arcLift > 0.5);
  assert.equal(leftOuterEarly.t, 0);

  // By fusion end (p = 1.0): every bubble has smoothly arrived at the center (t = 1, arcLift = 0)
  for (const s of [rightInnerStart, rightOuterStart, leftInnerStart, leftOuterStart]) {
    const done = evaluateBubbleMigration(s, 1.0);
    assert.equal(done.t, 1);
    assert.equal(done.arcLift, 0);
  }
});
