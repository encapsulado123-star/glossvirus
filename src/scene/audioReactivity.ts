export interface AudioReactiveState {
  /** Overall smoothed normalized acoustic energy [0..1] */
  level: number;
  /** Low-frequency band energy (~45-220Hz) for deep organic breathing & pulse [0..1] */
  bass: number;
  /** Mid-frequency band energy (~220-1800Hz) for vocal/melodic bubble bloom [0..1] */
  mid: number;
  /** High-frequency band energy (~1800-6500Hz) for delicate micro-vibration [0..1] */
  treble: number;
  /** Smooth onset transient pulse [0..1] for tactile rhythmic accents */
  beatPulse: number;
  /** Internal slow-tracking bass baseline for beat onset detection */
  bassBaseline: number;
}

export const ZERO_AUDIO_STATE: AudioReactiveState = {
  level: 0,
  bass: 0,
  mid: 0,
  treble: 0,
  beatPulse: 0,
  bassBaseline: 0,
};

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function bandAverage(
  bins: Uint8Array,
  sampleRate: number,
  fftSize: number,
  minHz: number,
  maxHz: number,
): number {
  if (bins.length === 0 || sampleRate <= 0 || fftSize <= 0) return 0;
  const hzPerBin = sampleRate / fftSize;
  const start = Math.max(1, Math.floor(minHz / hzPerBin + 0.5));
  const end = Math.min(bins.length - 1, Math.max(start, Math.floor(maxHz / hzPerBin)));
  if (end < start) return 0;

  let sum = 0;
  let count = 0;
  for (let i = start; i <= end; i++) {
    sum += bins[i] / 255;
    count++;
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Pure, deterministic audio-spectrum analyzer converting Web Audio FFT frequency bins into
 * smooth, noise-gated organic motion channels (`bass`, `mid`, `treble`, `level`, `beatPulse`).
 */
export function analyzeAudioSpectrum(
  frequencyData: Uint8Array,
  sampleRate: number,
  fftSize: number,
  sensitivity: number,
  prev: AudioReactiveState,
  dt: number,
): AudioReactiveState {
  const safeDt = Math.min(0.05, Math.max(0.002, dt));
  const gain = Math.max(0.3, Math.min(2.4, sensitivity));

  const rawBass = bandAverage(frequencyData, sampleRate, fftSize, 45, 220);
  const rawMid = bandAverage(frequencyData, sampleRate, fftSize, 220, 1800);
  const rawTreble = bandAverage(frequencyData, sampleRate, fftSize, 1800, 6500);

  // Soft noise-floor gate prevents room hiss from causing constant micro-jitter
  const gate = (raw: number, floor: number, curve: number): number => {
    const lifted = Math.max(0, raw - floor) / Math.max(0.05, 1 - floor);
    return clamp01(Math.pow(lifted * gain, curve));
  };

  const targetBass = gate(rawBass, 0.08, 1.12);
  const targetMid = gate(rawMid, 0.06, 1.08);
  const targetTreble = gate(rawTreble, 0.05, 1.05);
  const targetLevel = clamp01(targetBass * 0.45 + targetMid * 0.38 + targetTreble * 0.17);

  // Asymmetric attack/release envelope: responsive onset, silky liquid decay
  const smooth = (curr: number, target: number, attack: number, release: number): number => {
    const rate = target > curr ? attack : release;
    return curr + (target - curr) * (1 - Math.exp(-rate * safeDt));
  };

  const bass = smooth(prev.bass, targetBass, 18.0, 5.2);
  const mid = smooth(prev.mid, targetMid, 16.0, 5.8);
  const treble = smooth(prev.treble, targetTreble, 20.0, 7.0);
  const level = smooth(prev.level, targetLevel, 17.0, 5.4);

  // Adaptive slow bass baseline to catch gentle rhythmic beats & vocal accents
  const bassBaseline = prev.bassBaseline + (bass - prev.bassBaseline) * (1 - Math.exp(-2.2 * safeDt));
  const transient = clamp01((bass - bassBaseline - 0.035) * 3.4);
  const beatPulse =
    transient > prev.beatPulse
      ? prev.beatPulse + (transient - prev.beatPulse) * (1 - Math.exp(-24.0 * safeDt))
      : prev.beatPulse * Math.exp(-7.5 * safeDt);

  return {
    level,
    bass,
    mid,
    treble,
    beatPulse: beatPulse < 0.002 ? 0 : beatPulse,
    bassBaseline,
  };
}

/**
 * Decays an active AudioReactiveState cleanly back to zero when microphone mode is turned off.
 */
export function decayAudioState(prev: AudioReactiveState, dt: number): AudioReactiveState {
  const safeDt = Math.min(0.05, Math.max(0.002, dt));
  const k = Math.exp(-7.0 * safeDt);
  const level = prev.level * k;
  if (level < 0.002 && prev.beatPulse < 0.002) {
    return { ...ZERO_AUDIO_STATE };
  }
  return {
    level,
    bass: prev.bass * k,
    mid: prev.mid * k,
    treble: prev.treble * k,
    beatPulse: prev.beatPulse * k,
    bassBaseline: prev.bassBaseline * k,
  };
}

/**
 * Browser Web Audio API microphone analyzer.
 * Captures live microphone frequency data and releases hardware tracks cleanly on stop/dispose.
 */
export class MicrophoneAudioAnalyzer {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private freqBins: Uint8Array<ArrayBuffer> | null = null;
  private state: AudioReactiveState = { ...ZERO_AUDIO_STATE };
  private active = false;

  public isActive(): boolean {
    return this.active;
  }

  public async start(): Promise<void> {
    if (this.active) return;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      throw new Error('Microfone indisponível neste navegador.');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
        },
        video: false,
      });
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch (err) {
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          throw new Error('Permissão de microfone negada.');
        }
        if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          throw new Error('Nenhum microfone foi encontrado neste dispositivo.');
        }
        throw new Error('Não foi possível ativar o microfone.');
      }
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('Web Audio API indisponível neste navegador.');
    }

    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.72;
    analyser.minDecibels = -85;
    analyser.maxDecibels = -18;

    const source = ctx.createMediaStreamSource(stream);
    source.connect(analyser);

    this.stream = stream;
    this.audioCtx = ctx;
    this.analyser = analyser;
    this.source = source;
    this.freqBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    this.state = { ...ZERO_AUDIO_STATE };
    this.active = true;
  }

  public sample(dt: number, sensitivity: number): AudioReactiveState {
    if (!this.active || !this.analyser || !this.audioCtx || !this.freqBins) {
      this.state = decayAudioState(this.state, dt);
      return this.state;
    }

    this.analyser.getByteFrequencyData(this.freqBins);
    this.state = analyzeAudioSpectrum(
      this.freqBins,
      this.audioCtx.sampleRate,
      this.analyser.fftSize,
      sensitivity,
      this.state,
      dt,
    );
    return this.state;
  }

  public stop(): void {
    this.active = false;
    try {
      this.source?.disconnect();
    } catch {
      // ignore disconnect errors during teardown
    }
    this.source = null;
    this.analyser = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }

    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.freqBins = null;
  }

  public dispose(): void {
    this.stop();
    this.state = { ...ZERO_AUDIO_STATE };
  }
}
