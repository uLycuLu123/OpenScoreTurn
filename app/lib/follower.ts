import type { PageTransition, TrainingProfile } from "./types";

export interface FollowerUpdate {
  referenceIndex: number;
  confidence: number;
  transitions: PageTransition[];
}

export function quantizeFeature(vector: number[]): number[] {
  return Array.from({ length: 12 }, (_, index) =>
    Math.round(Math.min(1, Math.max(0, vector[index] ?? 0)) * 255),
  );
}

function dequantizeFeature(frame: number[]): number[] {
  return Array.from({ length: 12 }, (_, index) => (frame[index] ?? 0) / 255);
}

export class OnlineScoreFollower {
  private readonly reference: number[][];
  private readonly transitions: PageTransition[];
  private costs = new Map<number, number>([[0, 0]]);
  private nextTransitionIndex = 0;
  private stableFrames = 0;
  referenceIndex = 0;

  constructor(profile: TrainingProfile) {
    this.reference = profile.frames.map(dequantizeFeature);
    this.transitions = [...profile.transitions].sort((a, b) => a.frameIndex - b.frameIndex);
  }

  get isUsable(): boolean {
    return this.reference.length >= 30 && this.transitions.length > 0;
  }

  process(liveFeature: number[]): FollowerUpdate {
    if (!this.isUsable) {
      return { referenceIndex: 0, confidence: 0, transitions: [] };
    }

    const lower = Math.max(0, this.referenceIndex - 12);
    const upper = Math.min(this.reference.length - 1, this.referenceIndex + 72);
    const nextCosts = new Map<number, number>();
    let minimum = Number.POSITIVE_INFINITY;

    for (let candidate = lower; candidate <= upper; candidate += 1) {
      let predecessor = Number.POSITIVE_INFINITY;
      const penalties = [0.025, 0, 0.015, 0.045, 0.08];

      for (let step = 0; step <= 4; step += 1) {
        const prior = this.costs.get(candidate - step);
        if (prior === undefined) continue;
        predecessor = Math.min(predecessor, prior + penalties[step]);
      }

      if (!Number.isFinite(predecessor)) continue;
      const cost = predecessor + cosineDistance(liveFeature, this.reference[candidate]);
      nextCosts.set(candidate, cost);
      minimum = Math.min(minimum, cost);
    }

    if (nextCosts.size === 0) {
      this.reset(this.referenceIndex);
      return { referenceIndex: this.referenceIndex, confidence: 0, transitions: [] };
    }

    this.costs = new Map(
      [...nextCosts]
        .map(([index, cost]) => [index, cost - minimum] as const)
        .filter(([, cost]) => cost < 1.4),
    );

    const ordered = [...this.costs].sort((left, right) => {
      if (Math.abs(left[1] - right[1]) < 0.02) return right[0] - left[0];
      return left[1] - right[1];
    });
    const best = ordered[0];
    const secondBest = ordered[1]?.[1] ?? best[1] + 0.55;
    const confidence = Math.min(1, Math.max(0, (secondBest - best[1]) / 0.55));

    if (confidence >= 0.08) {
      this.stableFrames += 1;
      this.referenceIndex = Math.max(this.referenceIndex, best[0]);
    } else {
      this.stableFrames = Math.max(0, this.stableFrames - 1);
    }

    const crossed: PageTransition[] = [];
    if (this.stableFrames >= 3) {
      while (
        this.nextTransitionIndex < this.transitions.length &&
        this.transitions[this.nextTransitionIndex].frameIndex <= this.referenceIndex
      ) {
        crossed.push(this.transitions[this.nextTransitionIndex]);
        this.nextTransitionIndex += 1;
      }
    }

    return { referenceIndex: this.referenceIndex, confidence, transitions: crossed };
  }

  correctToPage(page: number): boolean {
    const candidates = this.transitions
      .map((transition, index) => ({ transition, index }))
      .filter(({ transition }) => transition.toPage === page);
    if (candidates.length === 0) return false;

    const nearest = candidates.reduce((current, candidate) =>
      Math.abs(candidate.transition.frameIndex - this.referenceIndex) <
      Math.abs(current.transition.frameIndex - this.referenceIndex)
        ? candidate
        : current,
    );

    this.reset(nearest.transition.frameIndex);
    this.nextTransitionIndex = Math.min(nearest.index + 1, this.transitions.length);
    return true;
  }

  reset(index = 0): void {
    this.referenceIndex = Math.min(Math.max(index, 0), Math.max(0, this.reference.length - 1));
    this.costs = new Map([[this.referenceIndex, 0]]);
    this.stableFrames = 0;
    this.nextTransitionIndex = this.transitions.findIndex(
      (transition) => transition.frameIndex > this.referenceIndex,
    );
    if (this.nextTransitionIndex < 0) this.nextTransitionIndex = this.transitions.length;
  }
}

function cosineDistance(left: number[], right: number[]): number {
  const count = Math.min(left.length, right.length);
  if (count === 0) return 1;

  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < count; index += 1) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  const denominator = Math.sqrt(leftNorm * rightNorm);
  if (denominator < 0.0001) return 1;
  return 1 - Math.min(1, Math.max(0, dot / denominator));
}
