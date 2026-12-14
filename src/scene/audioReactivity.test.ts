import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AudioReactiveState,
  ZERO_AUDIO_STATE,
  analyzeAudioSpectrum,
  decayAudioState,
} from './audioReactivity';
import { createSphereSwarm, getSwarmSpec, stepSphereSwarm } from './spherePhysics';

const SAMPLE_RATE = 48000;
const FFT_SIZE = 512;
const BIN_COUNT = FFT_SIZE / 2;

test('analyzeAudioSpectrum gates low ambient room noise cleanly to zero', () => {
  const bins = new Uint8Array(BIN_COUNT).fill(10); // ~0.039 normalized, below all band floors
  let state: AudioReactiveState = { ...ZERO_AUDIO_STATE };
  for (let i = 0; i < 15; i++) {
    state = analyzeAudioSpectrum(bins, SAMPLE_RATE, FFT_SIZE, 1.0, state, 0.016);
  }
  assert.equal(state.level, 0);
  assert.equal(state.bass, 0);
  assert.equal(state.mid, 0);
  assert.equal(state.treble, 0);
  assert.equal(state.beatPulse, 0);
});

test('analyzeAudioSpectrum separates bass onset from treble shimmer cleanly', () => {
  const hzPerBin = SAMPLE_RATE / FFT_SIZE;

  // 1) Pure bass burst (45..220 Hz)
  const bassBins = new Uint8Array(BIN_COUNT);
  for (let i = 0; i < BIN_COUNT; i++) {
    const hz = i * hzPerBin;
    if (hz >= 45 && hz <= 220) bassBins[i] = 220;
  }

  let bassState: AudioReactiveState = { ...ZERO_AUDIO_STATE };
  for (let i = 0; i < 10; i++) {
    bassState = analyzeAudioSpectrum(bassBins, SAMPLE_RATE, FFT_SIZE, 1.0, bassState, 0.016);
  }
  assert.ok(bassState.bass > 0.55, `Expected strong bass energy, got ${bassState.bass}`);
  assert.ok(bassState.beatPulse > 0.15, `Expected positive beat onset pulse, got ${bassState.beatPulse}`);
  assert.equal(bassState.treble, 0, 'Bass burst should not leak into treble band');

  // 2) Pure treble burst (1800..6500 Hz)
  const trebleBins = new Uint8Array(BIN_COUNT);
  for (let i = 0; i < BIN_COUNT; i++) {
    const hz = i * hzPerBin;
    if (hz >= 1800 && hz <= 6500) trebleBins[i] = 210;
  }

  let trebleState: AudioReactiveState = { ...ZERO_AUDIO_STATE };
  for (let i = 0; i < 10; i++) {
    trebleState = analyzeAudioSpectrum(trebleBins, SAMPLE_RATE, FFT_SIZE, 1.0, trebleState, 0.016);
  }
  assert.ok(trebleState.treble > 0.5, `Expected strong treble energy, got ${trebleState.treble}`);
  assert.equal(trebleState.bass, 0, 'Treble burst should not leak into bass band');
});

test('analyzeAudioSpectrum scales response proportionally with sensitivity', () => {
  const hzPerBin = SAMPLE_RATE / FFT_SIZE;
  const moderateBins = new Uint8Array(BIN_COUNT);
  for (let i = 0; i < BIN_COUNT; i++) {
    const hz = i * hzPerBin;
    if (hz >= 80 && hz <= 2000) moderateBins[i] = 110;
  }

  let lowSens: AudioReactiveState = { ...ZERO_AUDIO_STATE };
  let highSens: AudioReactiveState = { ...ZERO_AUDIO_STATE };
  for (let i = 0; i < 12; i++) {
    lowSens = analyzeAudioSpectrum(moderateBins, SAMPLE_RATE, FFT_SIZE, 0.5, lowSens, 0.016);
    highSens = analyzeAudioSpectrum(moderateBins, SAMPLE_RATE, FFT_SIZE, 1.8, highSens, 0.016);
  }

  assert.ok(
    highSens.level > lowSens.level * 1.8,
    `Expected high sensitivity (${highSens.level}) to exceed low sensitivity (${lowSens.level})`,
  );
});

test('decayAudioState smoothly relaxes active energy back to zero', () => {
  let state: AudioReactiveState = {
    level: 0.72,
    bass: 0.8,
    mid: 0.65,
    treble: 0.5,
    beatPulse: 0.6,
    bassBaseline: 0.4,
  };

  let prevLevel = state.level;
  for (let i = 0; i < 120; i++) {
    state = decayAudioState(state, 0.016);
    assert.ok(state.level <= prevLevel, 'Decay should be monotonically non-increasing');
    prevLevel = state.level;
  }

  assert.deepEqual(state, ZERO_AUDIO_STATE);
});

test('stepSphereSwarm pulses and vibrates smoothly with audio while preserving spherical silhouette', () => {
  const spec = getSwarmSpec('left', 1.0);
  const silentSwarm = createSphereSwarm(spec);
  const audioSwarm = createSphereSwarm(spec);

  const activeAudio: AudioReactiveState = {
    level: 0.68,
    bass: 0.72,
    mid: 0.64,
    treble: 0.58,
    beatPulse: 0.45,
    bassBaseline: 0.35,
  };

  for (let f = 0; f < 30; f++) {
    const t = f * 0.016;
    stepSphereSwarm(silentSwarm, 'left', {
      dt: 0.016,
      loopTime: t,
      turbulence: 1.0,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
      audio: ZERO_AUDIO_STATE,
    });
    stepSphereSwarm(audioSwarm, 'left', {
      dt: 0.016,
      loopTime: t,
      turbulence: 1.0,
      spacingFactor: 1.0,
      pointerLocal: null,
      pointerVelocity: { x: 0, y: 0 },
      pulseStrength: 0,
      audio: activeAudio,
    });
  }

  let meanScaleDelta = 0;
  let meanPosDelta = 0;
  let maxAudioR = 0;

  for (let i = 0; i < audioSwarm.length; i++) {
    const a = audioSwarm[i];
    const b = silentSwarm[i];
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z));
    assert.ok(a.scale >= 0.88 && a.scale <= 1.12, `Unexpected bubble scale ${a.scale}`);
    meanScaleDelta += Math.abs(a.scale - b.scale);
    meanPosDelta += Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    maxAudioR = Math.max(maxAudioR, Math.hypot(a.x, a.y, a.z));
  }

  meanScaleDelta /= audioSwarm.length;
  meanPosDelta /= audioSwarm.length;

  assert.ok(meanScaleDelta > 0.015, `Expected noticeable audio scale pulsing, got ${meanScaleDelta}`);
  assert.ok(meanPosDelta > 0.012, `Expected noticeable audio micro-vibration displacement, got ${meanPosDelta}`);
  assert.ok(maxAudioR <= 0.85, `Spherical silhouette must remain intact under audio, maxR=${maxAudioR}`);
});
