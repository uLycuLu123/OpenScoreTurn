export type ListeningMode = "solo" | "ensemble";

export type FeatureLayout = "classic-chroma-v1" | "multiband-chroma-v2";

export interface PageTransition {
  frameIndex: number;
  fromPage: number;
  toPage: number;
}

export interface TrainingProfile {
  version: 1 | 2;
  createdAt: string;
  sampleRate: number;
  intervalMs: number;
  frames: number[][];
  transitions: PageTransition[];
  listeningMode?: ListeningMode;
  featureLayout?: FeatureLayout;
}

export interface StoredScore {
  id: string;
  title: string;
  createdAt: string;
  pageCount: number;
  pdfData: ArrayBuffer;
  profile?: TrainingProfile;
}
