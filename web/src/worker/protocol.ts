import type { PlannedClip, Silence } from "../lib/align";

export type AnalyzeRequest = {
  type: "analyze";
  id: string;
  audio: ArrayBuffer;
  extension: string;
  noiseDb: number;
  minSilence: number;
  padding: number;
  lines: string[] | null;
};

export type ExportRequest = {
  type: "export";
  id: string;
  clips: { name: string; start: number; end: number }[];
};

export type WorkerIn = AnalyzeRequest | ExportRequest;

export type WorkerOut =
  | { type: "progress"; id: string; ratio: number; label: string }
  | {
      type: "analyzed";
      id: string;
      audioDuration: number;
      clips: PlannedClip[];
      silences: Silence[];
    }
  | { type: "exported"; id: string; files: { name: string; buffer: ArrayBuffer }[] }
  | { type: "error"; id: string; message: string };
