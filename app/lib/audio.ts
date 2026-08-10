import type { FeatureLayout, ListeningMode } from "./types";

export type FeatureHandler = (feature: number[]) => void;

type AudioWindow = Window &
  typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };

interface ListeningSettings {
  analyserSmoothing: number;
  minimumPeakDb: number;
  relativeFloorDb: number;
  temporalRetention: number;
}

const SETTINGS: Record<ListeningMode, ListeningSettings> = {
  solo: {
    analyserSmoothing: 0.12,
    minimumPeakDb: -68,
    relativeFloorDb: -54,
    temporalRetention: 0.18,
  },
  ensemble: {
    analyserSmoothing: 0.42,
    minimumPeakDb: -58,
    relativeFloorDb: -38,
    temporalRetention: 0.58,
  },
};

interface BinInfo {
  frequency: number;
  pitchClass: number;
  band: number;
}

const BAND_EDGES = [260, 1040];
const FEATURE_BANDS = 3;

export class ChromaTracker {
  readonly intervalMs = 50;

  private stream?: MediaStream;
  private context?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private analyser?: AnalyserNode;
  private animationFrame = 0;
  private lastSampleAt = 0;
  private bins: BinInfo[] = [];
  private spectrum = new Float32Array(0);
  private smoothedFeature?: number[];

  constructor(
    readonly listeningMode: ListeningMode = "solo",
    readonly featureLayout: FeatureLayout = "multiband-chroma-v2",
  ) {}

  get sampleRate(): number {
    return this.context?.sampleRate ?? 0;
  }

  async start(onFeature: FeatureHandler): Promise<void> {
    this.stop();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("当前浏览器不能读取麦克风。请使用 iPad 或 iPhone 的 Safari。 ");
    }

    const AudioContextClass =
      window.AudioContext ?? (window as AudioWindow).webkitAudioContext;
    if (!AudioContextClass) {
      throw new Error("当前浏览器不支持实时音频分析。 ");
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: false,
    });
    this.context = new AudioContextClass({ latencyHint: "interactive" });
    await this.context.resume();

    this.source = this.context.createMediaStreamSource(this.stream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = SETTINGS[this.listeningMode].analyserSmoothing;
    this.source.connect(this.analyser);

    this.spectrum = new Float32Array(this.analyser.frequencyBinCount);
    this.bins = this.makeBinMap(
      this.context.sampleRate,
      this.analyser.fftSize,
      this.analyser.frequencyBinCount,
    );
    this.smoothedFeature = undefined;
    this.lastSampleAt = 0;

    const sample = (timestamp: number) => {
      if (!this.analyser) return;
      if (timestamp - this.lastSampleAt >= this.intervalMs) {
        this.lastSampleAt = timestamp;
        const feature = this.extractFeature();
        if (feature) onFeature(feature);
      }
      this.animationFrame = requestAnimationFrame(sample);
    };
    this.animationFrame = requestAnimationFrame(sample);
  }

  stop(): void {
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    this.source?.disconnect();
    this.analyser?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());
    if (this.context && this.context.state !== "closed") void this.context.close();
    this.stream = undefined;
    this.context = undefined;
    this.source = undefined;
    this.analyser = undefined;
    this.smoothedFeature = undefined;
  }

  private makeBinMap(
    sampleRate: number,
    fftSize: number,
    binCount: number,
  ): BinInfo[] {
    return Array.from({ length: binCount }, (_, bin) => {
      const frequency = (bin * sampleRate) / fftSize;
      if (frequency < 55 || frequency > 5000) {
        return { frequency, pitchClass: -1, band: -1 };
      }
      const midi = 69 + 12 * Math.log2(frequency / 440);
      const band = frequency < BAND_EDGES[0] ? 0 : frequency < BAND_EDGES[1] ? 1 : 2;
      return {
        frequency,
        pitchClass: ((Math.round(midi) % 12) + 12) % 12,
        band,
      };
    });
  }

  private extractFeature(): number[] | null {
    if (!this.analyser || this.spectrum.length === 0) return null;
    this.analyser.getFloatFrequencyData(this.spectrum);

    const settings = SETTINGS[this.listeningMode];
    let peak = Number.NEGATIVE_INFINITY;
    for (let bin = 1; bin < this.spectrum.length; bin += 1) {
      if (this.bins[bin]?.pitchClass < 0) continue;
      const decibels = this.spectrum[bin];
      if (Number.isFinite(decibels)) peak = Math.max(peak, decibels);
    }
    if (peak < settings.minimumPeakDb) return null;

    if (this.featureLayout === "classic-chroma-v1") {
      return this.extractClassicChroma(peak);
    }
    return this.extractMultibandChroma(peak, settings);
  }

  private extractClassicChroma(peak: number): number[] | null {
    const chroma = Array.from({ length: 12 }, () => 0);
    for (let bin = 1; bin < this.spectrum.length; bin += 1) {
      const pitchClass = this.bins[bin]?.pitchClass ?? -1;
      if (pitchClass < 0) continue;
      const decibels = this.spectrum[bin];
      if (!Number.isFinite(decibels)) continue;
      const magnitude = 10 ** (decibels / 20);
      chroma[pitchClass] += Math.log1p(magnitude * 40);
    }
    if (peak < -68) return null;
    return normalize(chroma);
  }

  private extractMultibandChroma(peak: number, settings: ListeningSettings): number[] | null {
    const gatedFloor = peak + settings.relativeFloorDb;
    const chroma = Array.from({ length: FEATURE_BANDS * 12 }, () => 0);
    const bandEnergy = Array.from({ length: FEATURE_BANDS }, () => 0);

    for (let bin = 1; bin < this.spectrum.length; bin += 1) {
      const info = this.bins[bin];
      if (!info || info.pitchClass < 0) continue;
      const decibels = this.spectrum[bin];
      if (!Number.isFinite(decibels) || decibels < gatedFloor) continue;

      const relativeStrength = Math.max(0, (decibels - gatedFloor) / -settings.relativeFloorDb);
      const weight = relativeStrength ** 0.72;
      const index = info.band * 12 + info.pitchClass;
      chroma[index] += weight;
      bandEnergy[info.band] += weight;
    }

    if (bandEnergy.every((value) => value < 0.001)) return null;

    const totalEnergy = bandEnergy.reduce((sum, value) => sum + value, 0);
    const combined = Array.from({ length: FEATURE_BANDS * 12 }, () => 0);
    for (let band = 0; band < FEATURE_BANDS; band += 1) {
      const offset = band * 12;
      const local = normalize(chroma.slice(offset, offset + 12));
      if (!local) continue;
      const bandWeight = Math.sqrt(bandEnergy[band] / totalEnergy);
      for (let pitchClass = 0; pitchClass < 12; pitchClass += 1) {
        combined[offset + pitchClass] = local[pitchClass] * bandWeight;
      }
    }

    const normalized = normalize(combined);
    if (!normalized) return null;
    return this.smooth(normalized, settings.temporalRetention);
  }

  private smooth(feature: number[], retention: number): number[] {
    if (!this.smoothedFeature || this.smoothedFeature.length !== feature.length) {
      this.smoothedFeature = feature;
      return feature;
    }
    const blended = normalize(
      feature.map((value, index) =>
        value * (1 - retention) + (this.smoothedFeature?.[index] ?? 0) * retention,
      ),
    );
    this.smoothedFeature = blended ?? feature;
    return this.smoothedFeature;
  }
}

function normalize(vector: number[]): number[] | null {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm < 0.0001) return null;
  return vector.map((value) => value / norm);
}
