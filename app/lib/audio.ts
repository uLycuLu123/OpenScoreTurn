export type FeatureHandler = (feature: number[]) => void;

type AudioWindow = Window &
  typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };

export class ChromaTracker {
  readonly intervalMs = 50;

  private stream?: MediaStream;
  private context?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private analyser?: AnalyserNode;
  private animationFrame = 0;
  private lastSampleAt = 0;
  private pitchClasses: number[] = [];
  private spectrum = new Float32Array(0);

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
    this.analyser.smoothingTimeConstant = 0.12;
    this.source.connect(this.analyser);

    this.spectrum = new Float32Array(this.analyser.frequencyBinCount);
    this.pitchClasses = this.makePitchClassMap(
      this.context.sampleRate,
      this.analyser.fftSize,
      this.analyser.frequencyBinCount,
    );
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
  }

  private makePitchClassMap(
    sampleRate: number,
    fftSize: number,
    binCount: number,
  ): number[] {
    return Array.from({ length: binCount }, (_, bin) => {
      const frequency = (bin * sampleRate) / fftSize;
      if (frequency < 55 || frequency > 5000) return -1;
      const midi = 69 + 12 * Math.log2(frequency / 440);
      return ((Math.round(midi) % 12) + 12) % 12;
    });
  }

  private extractFeature(): number[] | null {
    if (!this.analyser || this.spectrum.length === 0) return null;
    this.analyser.getFloatFrequencyData(this.spectrum);

    let peak = Number.NEGATIVE_INFINITY;
    const chroma = Array.from({ length: 12 }, () => 0);
    for (let bin = 1; bin < this.spectrum.length; bin += 1) {
      const pitchClass = this.pitchClasses[bin];
      if (pitchClass < 0) continue;
      const decibels = this.spectrum[bin];
      if (!Number.isFinite(decibels)) continue;
      peak = Math.max(peak, decibels);
      const magnitude = 10 ** (decibels / 20);
      chroma[pitchClass] += Math.log1p(magnitude * 40);
    }

    if (peak < -68) return null;
    const norm = Math.sqrt(chroma.reduce((sum, value) => sum + value * value, 0));
    if (norm < 0.0001) return null;
    return chroma.map((value) => value / norm);
  }
}

