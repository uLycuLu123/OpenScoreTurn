export interface PageTransition {
  frameIndex: number;
  fromPage: number;
  toPage: number;
}

export interface TrainingProfile {
  version: 1;
  createdAt: string;
  sampleRate: number;
  intervalMs: number;
  frames: number[][];
  transitions: PageTransition[];
}

export interface StoredScore {
  id: string;
  title: string;
  createdAt: string;
  pageCount: number;
  pdfData: ArrayBuffer;
  profile?: TrainingProfile;
}

