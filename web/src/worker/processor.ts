import { FFmpeg } from "@ffmpeg/ffmpeg";
import { toBlobURL } from "@ffmpeg/util";
import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";
import { AlignError, planSplits } from "../lib/align";
import type { WorkerIn, WorkerOut } from "./protocol";

const ffmpeg = new FFmpeg();
const logLines: string[] = [];
let ready: Promise<void> | null = null;
let sourceName = "";
let stage: "detect" | "encode" = "detect";
let encodeIndex = 0;
let encodeCount = 1;
let activeId = "";
let knownDuration = 0;

function post(message: WorkerOut, transfer: ArrayBuffer[] = []) {
  self.postMessage(message, { transfer });
}

function friendly(error: unknown): string {
  if (error instanceof AlignError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  if (/memory|out of bounds|allocation failed/i.test(message)) {
    return "The browser ran out of memory while processing this file. Try a shorter file, or use node split.js.";
  }
  if (/unknown encoder|libmp3lame/i.test(message)) {
    return "This browser build cannot encode MP3. Reload the page and try again.";
  }
  return message || "Something went wrong while processing the audio.";
}

async function ensureLoaded(id: string) {
  if (ffmpeg.loaded) return;
  if (!ready) {
    ready = (async () => {
      post({ type: "progress", id, ratio: 0.02, label: "Loading audio tools" });
      const coreHref = new URL(coreURL, self.location.href).href;
      const wasmHref = new URL(wasmURL, self.location.href).href;
      await ffmpeg.load({
        coreURL: await toBlobURL(coreHref, "text/javascript"),
        wasmURL: await toBlobURL(wasmHref, "application/wasm"),
      });
    })();
  }
  await ready;
}

ffmpeg.on("log", ({ message }) => {
  logLines.push(message);
  if (stage !== "detect" || !(knownDuration > 0) || !activeId) return;
  const match = message.match(/time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) return;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  const ratio = 0.12 + Math.max(0, Math.min(1, seconds / knownDuration)) * 0.8;
  post({ type: "progress", id: activeId, ratio, label: "Finding pauses" });
});

ffmpeg.on("progress", ({ progress }) => {
  const value = Math.max(0, Math.min(1, progress));
  if (!activeId) return;
  if (stage === "detect") {
    post({ type: "progress", id: activeId, ratio: 0.12 + value * 0.8, label: "Finding pauses" });
    return;
  }
  const overall = (encodeIndex + value) / Math.max(1, encodeCount);
  post({
    type: "progress",
    id: activeId,
    ratio: overall,
    label: `Encoding clip ${encodeIndex + 1} of ${encodeCount}`,
  });
});

async function probeDuration(fileName: string): Promise<number> {
  logLines.length = 0;
  try {
    await ffmpeg.exec(["-hide_banner", "-i", fileName]);
  } catch {
    // ffmpeg exits with an error when it is only asked to inspect a file.
  }
  const match = logLines.join("\n").match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!match) throw new Error("Could not read this audio file. It may be damaged or use an unsupported codec.");
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

async function analyze(message: Extract<WorkerIn, { type: "analyze" }>) {
  activeId = message.id;
  stage = "detect";
  await ensureLoaded(message.id);
  const extension = ["mp3", "wav", "m4a"].includes(message.extension) ? message.extension : "mp3";
  if (sourceName) {
    try {
      await ffmpeg.deleteFile(sourceName);
    } catch {
      // The previous source is already gone.
    }
  }
  sourceName = `source.${extension}`;
  await ffmpeg.writeFile(sourceName, new Uint8Array(message.audio));
  post({ type: "progress", id: message.id, ratio: 0.1, label: "Reading audio" });
  const audioDuration = await probeDuration(sourceName);
  knownDuration = audioDuration;
  if (!(audioDuration > 0)) throw new Error("This audio file has no duration.");

  logLines.length = 0;
  const noise = `${message.noiseDb}dB`;
  const detect = await ffmpeg.exec([
    "-hide_banner",
    "-nostdin",
    "-i",
    sourceName,
    "-vn",
    "-af",
    `silencedetect=noise=${noise}:d=${message.minSilence.toFixed(3)}`,
    "-f",
    "null",
    "-",
  ]);
  if (detect !== 0) {
    throw new Error("Could not read this audio file. It may be damaged or use an unsupported codec.");
  }

  post({ type: "progress", id: message.id, ratio: 0.94, label: "Choosing cuts" });
  const plan = planSplits({
    log: logLines.join("\n"),
    audioDuration,
    lines: message.lines,
    minSilence: message.minSilence,
    padding: message.padding,
  });
  post({
    type: "analyzed",
    id: message.id,
    audioDuration,
    clips: plan.clips,
    silences: plan.silences,
  });
}

async function exportClips(message: Extract<WorkerIn, { type: "export" }>) {
  activeId = message.id;
  stage = "encode";
  await ensureLoaded(message.id);
  if (!sourceName) throw new Error("Analyze the audio before downloading clips.");
  encodeCount = message.clips.length;
  const files: { name: string; buffer: ArrayBuffer }[] = [];
  for (let index = 0; index < message.clips.length; index++) {
    encodeIndex = index;
    const clip = message.clips[index];
    const outName = `clip-${index}.mp3`;
    post({
      type: "progress",
      id: message.id,
      ratio: index / Math.max(1, message.clips.length),
      label: `Encoding clip ${index + 1} of ${message.clips.length}`,
    });
    const code = await ffmpeg.exec([
      "-hide_banner",
      "-nostdin",
      "-loglevel",
      "error",
      "-i",
      sourceName,
      "-vn",
      "-af",
      `atrim=start=${clip.start.toFixed(3)}:end=${clip.end.toFixed(3)},asetpts=PTS-STARTPTS`,
      "-c:a",
      "libmp3lame",
      "-q:a",
      "2",
      outName,
    ]);
    if (code !== 0) throw new Error(`Could not encode ${clip.name}.`);
    const data = await ffmpeg.readFile(outName);
    if (!(data instanceof Uint8Array)) throw new Error(`Could not read ${clip.name}.`);
    const copy = new ArrayBuffer(data.byteLength);
    new Uint8Array(copy).set(data);
    files.push({ name: clip.name, buffer: copy });
    await ffmpeg.deleteFile(outName);
  }
  post(
    { type: "exported", id: message.id, files },
    files.map((file) => file.buffer),
  );
}

self.onmessage = (event: MessageEvent<WorkerIn>) => {
  const message = event.data;
  const run = message.type === "analyze" ? analyze(message) : exportClips(message);
  run.catch((error: unknown) => {
    post({ type: "error", id: message.id, message: friendly(error) });
  });
};
