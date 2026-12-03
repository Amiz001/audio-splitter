#!/usr/bin/env node
"use strict";

/**
 * Split a long dialog MP3 into one clip per script line.
 *
 *   node split.js
 *   node split.js --lang tamil
 *   node split.js --lang english --dry-run
 *   node split.js --noise=-35dB --min-silence=0.3
 *
 * Setup, the report columns, and the cuts.json override are in README.md.
 */

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const INPUT_DIR = path.join(ROOT, "input");
const OUTPUT_DIR = path.join(ROOT, "output");

const PADDING_SECONDS = 0.15;
// Spoken time should land close to each line's share of the audio, in seconds.
// Squared seconds keeps a two-word title from outweighing a whole sentence.
// The silence term only breaks close calls toward the longer pause, so a gap
// inside a two-sentence line is not cut just because it is a little longer.
const SILENCE_WEIGHT = 0.08;
const SHORT_RATIO = 0.6;
const LONG_RATIO = 1.7;
const MIN_FLAG_SECONDS = 0.45;
const EDGE_SECONDS = 0.05;

const HELP = `Split dialog MP3s into one clip per script line.

Usage:
  node split.js
  node split.js --lang tamil
  node split.js --lang english,tamil
  node split.js --dry-run
  node split.js --noise=-35dB --min-silence=0.3

Options:
  --lang <name>         Language to split. Repeat it, or separate names with
                        commas. Default: every complete pair in input/.
  --noise <level>       silencedetect noise floor. Default: -35dB.
  --min-silence <sec>   Shortest pause that counts. Default: 0.3.
  --dry-run             Write the report and detected cuts, not the audio.
  --help                Show this help.

Each language is a pair of files:
  input/<language>.mp3
  input/<language>.txt
`;

function userError(message) {
  const error = new Error(message);
  error.userError = true;
  throw error;
}

function rel(filePath) {
  return path.relative(ROOT, filePath).split(path.sep).join("/");
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function format3(value) {
  return round3(value).toFixed(3);
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function csvField(value) {
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function preview(text) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 70 ? `${flat.slice(0, 67)}...` : flat;
}

function displayName(stem) {
  // input/sinhala.mp3 is the English dialog. The files kept that name by mistake.
  if (stem.toLowerCase() === "sinhala") return "English";
  return stem.charAt(0).toUpperCase() + stem.slice(1).toLowerCase();
}

function clipFileName(language, index, count) {
  const width = Math.max(2, String(count).length);
  return `${language} - ${String(index).padStart(width, "0")}.mp3`;
}

function takeValue(argv, index, name) {
  const token = argv[index];
  const equals = token.indexOf("=");
  if (equals !== -1) return { value: token.slice(equals + 1), next: index };
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    userError(`Missing value for ${name}.`);
  }
  return { value, next: index + 1 };
}

function normalizeNoise(raw) {
  if (raw == null || String(raw).trim() === "") {
    userError("Missing value for --noise. Example: --noise=-35dB");
  }
  const match = String(raw).trim().match(/^(-?\d+(?:\.\d+)?)(?:dB)?$/i);
  if (!match) {
    userError(`Invalid --noise value "${raw}". Use a level like -35dB.`);
  }
  const level = Number(match[1]);
  if (!Number.isFinite(level) || level >= 0 || level < -90) {
    userError(`Invalid --noise value "${raw}". Use a negative level like -35dB.`);
  }
  return `${match[1]}dB`;
}

function normalizeMinSilence(raw) {
  if (raw == null || String(raw).trim() === "") {
    userError("Missing value for --min-silence. Example: --min-silence=0.3");
  }
  const match = String(raw).trim().match(/^(\d+(?:\.\d+)?)s?$/i);
  if (!match) {
    userError(`Invalid --min-silence value "${raw}". Use seconds, like 0.3.`);
  }
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds < 0.05 || seconds > 5) {
    userError("--min-silence must be between 0.05 and 5 seconds.");
  }
  return seconds;
}

function parseArgs(argv) {
  const parsed = {
    langs: [],
    noise: "-35dB",
    minSilence: "0.3",
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--dry-run") {
      parsed.dryRun = true;
    } else if (arg === "--lang" || arg.startsWith("--lang=")) {
      const taken = takeValue(argv, i, "--lang");
      i = taken.next;
      parsed.langs.push(taken.value);
    } else if (arg === "--noise" || arg.startsWith("--noise=")) {
      const taken = takeValue(argv, i, "--noise");
      i = taken.next;
      parsed.noise = taken.value;
    } else if (arg === "--min-silence" || arg.startsWith("--min-silence=")) {
      const taken = takeValue(argv, i, "--min-silence");
      i = taken.next;
      parsed.minSilence = taken.value;
    } else {
      userError(`Unknown option: ${arg}\n\n${HELP}`);
    }
  }

  return {
    langs: parsed.langs,
    noise: normalizeNoise(parsed.noise),
    minSilence: normalizeMinSilence(parsed.minSilence),
    dryRun: parsed.dryRun,
    help: parsed.help,
  };
}

function spawn(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) {
    if (result.error.code === "ENOENT") {
      userError(
        `${command} was not found on PATH.\n` +
          "Install ffmpeg (the install includes ffprobe), then open a new terminal and run this again.\n" +
          "Windows: winget install Gyan.FFmpeg\n" +
          "https://ffmpeg.org/download.html"
      );
    }
    userError(`${command} failed to start: ${result.error.message}`);
  }
  return result;
}

function assertTools() {
  const ffmpeg = spawn("ffmpeg", ["-version"]);
  if (ffmpeg.status !== 0) {
    userError("ffmpeg is on PATH but `ffmpeg -version` failed. Reinstall ffmpeg and try again.");
  }
  const ffprobe = spawn("ffprobe", ["-version"]);
  if (ffprobe.status !== 0) {
    userError("ffprobe was not found. It ships with ffmpeg; reinstall ffmpeg and try again.");
  }
}

function discoverLanguages() {
  if (!fs.existsSync(INPUT_DIR)) {
    userError(
      `Missing input folder: ${rel(INPUT_DIR)}\n` +
        "Add one pair per language: input/<language>.mp3 and input/<language>.txt"
    );
  }

  const grouped = new Map();
  for (const entry of fs.readdirSync(INPUT_DIR, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (ext !== ".mp3" && ext !== ".txt") continue;
    const stem = path.basename(entry.name, path.extname(entry.name));
    const key = stem.toLowerCase();
    if (!grouped.has(key)) grouped.set(key, { key, stem, mp3: null, txt: null });
    const row = grouped.get(key);
    row.stem = stem;
    if (ext === ".mp3") row.mp3 = path.join(INPUT_DIR, entry.name);
    if (ext === ".txt") row.txt = path.join(INPUT_DIR, entry.name);
  }

  return [...grouped.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function languageByName(available, name) {
  const key = name.trim().toLowerCase();
  if (!key || key.includes("/") || key.includes("\\") || key.includes("..")) {
    userError(`Invalid --lang value "${name}". Use a file name like tamil or english.`);
  }
  const direct = available.find((language) => language.key === key);
  if (direct) return direct;
  // --lang english reads input/sinhala.mp3 when there is no english pair.
  if (key === "english") return available.find((language) => language.key === "sinhala") || null;
  return null;
}

function selectLanguages(available, requested) {
  if (!available.length) {
    userError(
      "No input files found.\n" +
        "Add one pair per language: input/<language>.mp3 and input/<language>.txt"
    );
  }

  const names = [];
  for (const chunk of requested) {
    for (const part of String(chunk).split(",")) {
      const name = part.trim();
      if (!name) continue;
      if (name.toLowerCase() === "both" || name.toLowerCase() === "all") return available;
      names.push(name);
    }
  }

  const chosen = names.length ? names : available.map((language) => language.stem);
  const selected = [];
  const seen = new Set();
  for (const name of chosen) {
    const language = languageByName(available, name);
    if (!language) {
      const found = available.map((item) => displayName(item.stem)).join(", ") || "(none)";
      userError(
        `Missing input files for "${name.trim()}".\n` +
          `Expected ${rel(INPUT_DIR)}/${name.trim()}.mp3 and ${rel(INPUT_DIR)}/${name.trim()}.txt\n` +
          `Languages found in input/: ${found}`
      );
    }
    if (seen.has(language.key)) continue;
    seen.add(language.key);
    selected.push(language);
  }
  return selected;
}

function requirePair(language) {
  const missing = [];
  if (!language.txt || !fs.existsSync(language.txt)) missing.push(`${language.stem}.txt`);
  if (!language.mp3 || !fs.existsSync(language.mp3)) missing.push(`${language.stem}.mp3`);
  if (missing.length) {
    userError(
      `Missing input file${missing.length > 1 ? "s" : ""}: ${missing
        .map((name) => `${rel(INPUT_DIR)}/${name}`)
        .join(", ")}\n` +
        `Each language needs both ${language.stem}.txt and ${language.stem}.mp3.`
    );
  }
}

let graphemeSegmenter;
function speechChars(text) {
  const compact = text.replace(/\s+/gu, "");
  if (!compact) return 1;
  if (graphemeSegmenter === undefined) {
    try {
      graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    } catch {
      graphemeSegmenter = null;
    }
  }
  if (!graphemeSegmenter) return Math.max(1, Array.from(compact).length);
  let count = 0;
  for (const _part of graphemeSegmenter.segment(compact)) count += 1;
  return Math.max(1, count);
}

function readScript(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    userError(`Could not read ${rel(file)}: ${error.message}`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const lines = [];
  const notes = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    lines.push(line);
    if (!/\p{L}|\p{N}/u.test(line)) {
      notes.push(
        `Line ${index + 1} (${JSON.stringify(line)}) has no letters or numbers. It is still a clip.`
      );
    }
  });
  if (!lines.length) userError(`${rel(file)} has no script lines.`);
  return { lines, notes };
}

function probeDuration(audioPath) {
  const result = spawn("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    audioPath,
  ]);
  if (result.status !== 0) {
    const detail = (result.stderr || "").trim();
    userError(
      `ffprobe could not read ${rel(audioPath)}.` + (detail ? `\n${detail}` : "")
    );
  }
  const duration = Number.parseFloat(String(result.stdout).trim());
  if (!Number.isFinite(duration) || duration <= 0) {
    userError(`ffprobe did not return a duration for ${rel(audioPath)}.`);
  }
  return duration;
}

function parseSilenceLog(log, audioDuration) {
  const silences = [];
  let pendingStart = null;
  const number = String.raw`[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?`;
  const startPattern = new RegExp(String.raw`silence_start:\s*(${number})`);
  const endPattern = new RegExp(String.raw`silence_end:\s*(${number})`);
  const durationPattern = new RegExp(String.raw`silence_duration:\s*(${number})`);

  for (const line of String(log).split(/\r?\n/)) {
    const startMatch = line.match(startPattern);
    const endMatch = line.match(endPattern);
    const durationMatch = line.match(durationPattern);
    if (startMatch) pendingStart = Number(startMatch[1]);
    if (endMatch && pendingStart !== null) {
      const end = Number(endMatch[1]);
      const duration = durationMatch ? Number(durationMatch[1]) : end - pendingStart;
      if (end > pendingStart) {
        silences.push({
          start: pendingStart,
          end,
          duration: duration > 0 ? duration : end - pendingStart,
        });
      }
      pendingStart = null;
    }
  }

  if (pendingStart !== null && audioDuration > pendingStart) {
    silences.push({
      start: pendingStart,
      end: audioDuration,
      duration: audioDuration - pendingStart,
    });
  }
  return silences;
}

function mergeSilences(silences) {
  const sorted = [...silences].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const silence of sorted) {
    if (!(silence.end > silence.start)) continue;
    const last = merged[merged.length - 1];
    if (last && silence.start <= last.end + 0.02) {
      last.end = Math.max(last.end, silence.end);
      last.duration = last.end - last.start;
    } else {
      merged.push({
        start: silence.start,
        end: silence.end,
        duration: silence.end - silence.start,
      });
    }
  }
  return merged;
}

function classifySilences(silences, audioDuration) {
  let speechStart = 0;
  let speechEnd = audioDuration;
  const internal = [];

  for (const silence of silences) {
    const reachesStart = silence.start <= EDGE_SECONDS;
    const reachesEnd = silence.end >= audioDuration - EDGE_SECONDS;
    if (reachesStart && reachesEnd) {
      speechStart = audioDuration;
      speechEnd = 0;
      continue;
    }
    if (reachesStart) {
      speechStart = Math.max(speechStart, silence.end);
      continue;
    }
    if (reachesEnd) {
      speechEnd = Math.min(speechEnd, silence.start);
      continue;
    }
    internal.push(silence);
  }

  const pauses = internal.filter(
    (silence) => silence.end > speechStart + 0.01 && silence.start < speechEnd - 0.01
  );
  pauses.forEach((silence, index) => {
    silence.index = index;
  });
  return { speechStart, speechEnd, pauses };
}

// A click shorter than 0.2s before the first real pause is not a spoken line.
// The same applies to a click after the last pause. Drop those so the first
// and last clips are not stuck to a noise spike.
function trimEdgeBlips(speechStart, speechEnd, pauses, minimumPauses) {
  const next = pauses.map((silence) => ({ ...silence }));
  let start = speechStart;
  let end = speechEnd;
  const leadingFragment = next.length ? next[0].start - start : Infinity;
  if (leadingFragment >= 0 && leadingFragment < 0.2) {
    start = next[0].end;
    next.shift();
  }
  const trailingFragment = next.length ? end - next[next.length - 1].end : Infinity;
  if (trailingFragment >= 0 && trailingFragment < 0.2) {
    end = next[next.length - 1].start;
    next.pop();
  }
  if (next.length < minimumPauses) {
    return { speechStart, speechEnd, pauses };
  }
  next.forEach((silence, index) => {
    silence.index = index;
  });
  return { speechStart: start, speechEnd: end, pauses: next };
}

function chooseCutSilences(silences, speechStart, speechEnd, weights, minSilence) {
  const lineCount = weights.length;
  if (lineCount <= 1) return [];

  const pieceCount = silences.length + 1;
  const pieceDur = [];
  for (let i = 0; i < pieceCount; i++) {
    const start = i === 0 ? speechStart : silences[i - 1].end;
    const end = i === pieceCount - 1 ? speechEnd : silences[i].start;
    pieceDur.push(Math.max(0, end - start));
  }

  const prefix = [0];
  for (const duration of pieceDur) prefix.push(prefix[prefix.length - 1] + duration);
  const totalSpeech = prefix[pieceCount];
  const totalChars = weights.reduce((sum, weight) => sum + weight, 0);
  const expected = weights.map((weight) => (totalSpeech * weight) / totalChars);

  const dp = Array.from({ length: lineCount + 1 }, () => Array(pieceCount).fill(Infinity));
  const back = Array.from({ length: lineCount + 1 }, () => Array(pieceCount).fill(-1));

  function speechBetween(startPiece, endPiece) {
    return prefix[endPiece + 1] - prefix[startPiece];
  }

  function segmentCost(lineIndex, startPiece, endPiece, isLast) {
    const actual = speechBetween(startPiece, endPiece);
    const target = expected[lineIndex];
    const difference = actual - target;
    let cost = difference * difference;
    if (!isLast) {
      const silenceDuration = Math.max(silences[endPiece].duration, 1e-3);
      const floor = Math.max(minSilence, 1e-3);
      cost -= SILENCE_WEIGHT * Math.log(silenceDuration / floor);
    }
    return cost;
  }

  for (let endPiece = 0; endPiece < pieceCount; endPiece++) {
    const isLast = endPiece === pieceCount - 1;
    if (isLast && lineCount !== 1) continue;
    if (pieceCount - 1 - endPiece < lineCount - 1) continue;
    dp[1][endPiece] = segmentCost(0, 0, endPiece, isLast);
    back[1][endPiece] = 0;
  }

  for (let line = 2; line <= lineCount; line++) {
    for (let endPiece = line - 1; endPiece < pieceCount; endPiece++) {
      const isLast = endPiece === pieceCount - 1;
      if (isLast && line !== lineCount) continue;
      if (pieceCount - 1 - endPiece < lineCount - line) continue;

      let best = Infinity;
      let bestStart = -1;
      for (let startPiece = line - 1; startPiece <= endPiece; startPiece++) {
        const previous = dp[line - 1][startPiece - 1];
        if (!Number.isFinite(previous)) continue;
        const cost = previous + segmentCost(line - 1, startPiece, endPiece, isLast);
        if (cost < best) {
          best = cost;
          bestStart = startPiece;
        }
      }
      dp[line][endPiece] = best;
      back[line][endPiece] = bestStart;
    }
  }

  if (!Number.isFinite(dp[lineCount][pieceCount - 1])) {
    userError("Could not align the script lines to the detected pauses.");
  }

  const segments = [];
  let endPiece = pieceCount - 1;
  for (let line = lineCount; line >= 1; line--) {
    const startPiece = back[line][endPiece];
    if (startPiece < 0) userError("Could not align the script lines to the detected pauses.");
    segments.push({ startPiece, endPiece });
    endPiece = startPiece - 1;
  }
  segments.reverse();

  return segments.slice(0, -1).map((segment) => ({ ...silences[segment.endPiece] }));
}

function detectSilences(audioPath, noise, minSilence) {
  const result = spawn("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-nostats",
    "-i",
    audioPath,
    "-vn",
    "-af",
    `silencedetect=noise=${noise}:d=${minSilence.toFixed(3)}`,
    "-f",
    "null",
    "-",
  ]);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim().split(/\r?\n/).slice(-12).join("\n");
    userError(
      `ffmpeg could not scan ${rel(audioPath)} for pauses.` + (detail ? `\n${detail}` : "")
    );
  }
  return `${result.stderr || ""}\n${result.stdout || ""}`;
}

function buildClipRanges(lineCount, cuts, audioDuration, speechStart, speechEnd) {
  const expectedCuts = Math.max(0, lineCount - 1);
  if (cuts.length !== expectedCuts) {
    userError(`Expected ${expectedCuts} cuts for ${lineCount} lines, but got ${cuts.length}.`);
  }

  const ranges = [];
  for (let i = 0; i < lineCount; i++) {
    const previous = i === 0 ? null : cuts[i - 1];
    const next = i === lineCount - 1 ? null : cuts[i];
    let start;
    let end;

    if (previous) {
      const allow = Math.min(PADDING_SECONDS, Math.max(0, (previous.end - previous.start) / 2));
      start = previous.end - allow;
    } else {
      start = speechStart - PADDING_SECONDS;
    }

    if (next) {
      const allow = Math.min(PADDING_SECONDS, Math.max(0, (next.end - next.start) / 2));
      end = next.start + allow;
    } else {
      end = speechEnd + PADDING_SECONDS;
    }

    start = round3(Math.min(audioDuration, Math.max(0, start)));
    end = round3(Math.min(audioDuration, Math.max(0, end)));
    ranges.push({ start, end, duration: round3(end - start) });
  }

  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].end) {
      const mid = round3((ranges[i - 1].end + ranges[i].start) / 2);
      ranges[i - 1].end = mid;
      ranges[i - 1].duration = round3(mid - ranges[i - 1].start);
      ranges[i].start = mid;
      ranges[i].duration = round3(ranges[i].end - mid);
    }
  }

  for (let i = 0; i < ranges.length; i++) {
    if (!(ranges[i].end > ranges[i].start)) {
      userError(
        `Clip ${String(i).padStart(2, "0")} has no audio (${format3(ranges[i].start)}s to ${format3(ranges[i].end)}s).\n` +
          "The timestamps in cuts.json are too close together, out of order, or outside the speech."
      );
    }
  }
  return ranges;
}

function speechInside(range, silences) {
  let silent = 0;
  const span = range.end - range.start;
  for (const silence of silences) {
    const start = Math.max(range.start, silence.start);
    const end = Math.min(range.end, silence.end);
    if (end > start) silent += end - start;
  }
  return Math.max(0, span - silent);
}

function applyWarnings(lines, ranges, silences, weights) {
  const speeches = ranges.map((range) => speechInside(range, silences));
  const totalSpeech = speeches.reduce((sum, seconds) => sum + seconds, 0);
  const totalChars = weights.reduce((sum, weight) => sum + weight, 0);

  return ranges.map((range, index) => {
    const speech = speeches[index];
    const expected = totalChars > 0 ? (totalSpeech * weights[index]) / totalChars : 0;
    const ratio = expected > 0.05 ? speech / expected : 1;
    const difference = Math.abs(speech - expected);
    let warning = "";
    if (expected > 0.05 && difference >= MIN_FLAG_SECONDS && ratio < SHORT_RATIO) {
      warning = `short for its text (speech ${speech.toFixed(2)}s, expected about ${expected.toFixed(2)}s)`;
    } else if (expected > 0.05 && difference >= MIN_FLAG_SECONDS && ratio > LONG_RATIO) {
      warning = `long for its text (speech ${speech.toFixed(2)}s, expected about ${expected.toFixed(2)}s)`;
    }
    return {
      ...range,
      speech,
      expected,
      warning,
      text: lines[index],
    };
  });
}

function cutRecord(silence, afterLine) {
  const start = round3(silence.start);
  const end = round3(silence.end);
  return {
    afterLine,
    silenceIndex: silence.index ?? null,
    start,
    end,
    cut: round3((start + end) / 2),
    silenceDuration: round3(end - start),
  };
}

function writeDetected(file, payload) {
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function pointCut(time, index, audioDuration) {
  if (!Number.isFinite(time)) userError(`Cut ${index + 1} in cuts.json is not a number.`);
  if (time < -0.02 || time > audioDuration + 0.02) {
    userError(
      `Cut ${index + 1} in cuts.json (${time}) is outside the audio (0–${format3(audioDuration)}s).`
    );
  }
  const clamped = Math.min(audioDuration, Math.max(0, time));
  return { start: clamped, end: clamped, duration: 0, cut: clamped };
}

function loadOverride(file, lineCount, audioDuration) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    userError(`Could not read ${rel(file)}: ${error.message}`);
  }

  const rawCuts = Array.isArray(data) ? data : data && data.cuts;
  if (!Array.isArray(rawCuts)) {
    userError(`${rel(file)} must be a list of cuts, or an object with a cuts array.`);
  }

  const expected = Math.max(0, lineCount - 1);
  if (rawCuts.length !== expected) {
    userError(
      `${rel(file)} has ${rawCuts.length} cuts, but ${lineCount} script lines need ${expected}.`
    );
  }

  const cuts = rawCuts.map((entry, index) => {
    if (typeof entry === "number") return pointCut(entry, index, audioDuration);
    if (entry && typeof entry === "object") {
      if (entry.start != null && entry.end != null) {
        const start = Number(entry.start);
        const end = Number(entry.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
          userError(`Cut ${index + 1} in ${rel(file)} has an invalid start/end.`);
        }
        if (start < -0.05 || end > audioDuration + 0.05) {
          userError(
            `Cut ${index + 1} in ${rel(file)} (${start}–${end}) is outside the audio (0–${format3(audioDuration)}s).`
          );
        }
        const clampedStart = Math.min(audioDuration, Math.max(0, start));
        const clampedEnd = Math.min(audioDuration, Math.max(0, end));
        return {
          start: clampedStart,
          end: clampedEnd,
          duration: clampedEnd - clampedStart,
          cut: (clampedStart + clampedEnd) / 2,
        };
      }
      if (entry.cut != null || entry.time != null) {
        return pointCut(Number(entry.cut ?? entry.time), index, audioDuration);
      }
    }
    userError(
      `Cut ${index + 1} in ${rel(file)} must be a time in seconds, or an object with start and end.`
    );
  });

  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i].start < cuts[i - 1].end - 0.001) {
      userError(`${rel(file)} has overlapping or out-of-order cuts (${i} then ${i + 1}).`);
    }
  }

  let speechWindow = null;
  if (!Array.isArray(data) && data && data.speechStart != null && data.speechEnd != null) {
    const speechStart = Number(data.speechStart);
    const speechEnd = Number(data.speechEnd);
    if (!Number.isFinite(speechStart) || !Number.isFinite(speechEnd) || !(speechEnd > speechStart)) {
      userError(`${rel(file)} has an invalid speechStart/speechEnd.`);
    }
    speechWindow = {
      speechStart: Math.min(audioDuration, Math.max(0, speechStart)),
      speechEnd: Math.min(audioDuration, Math.max(0, speechEnd)),
    };
  }

  return { cuts, speechWindow };
}

function writeReport(file, language, clips) {
  const header = ["clip_number", "filename", "start", "end", "duration", "script_text", "warning"];
  const rows = [header.join(",")];
  clips.forEach((clip, index) => {
    const filename = clipFileName(language, index, clips.length);
    rows.push(
      [
        index,
        csvField(filename),
        format3(clip.start),
        format3(clip.end),
        format3(clip.duration),
        csvField(clip.text),
        csvField(clip.warning),
      ].join(",")
    );
  });
  fs.writeFileSync(file, `\uFEFF${rows.join("\n")}\n`, "utf8");
}

function encodeClip(audioPath, outputPath, start, end) {
  const filter = `atrim=start=${format3(start)}:end=${format3(end)},asetpts=PTS-STARTPTS`;
  const result = spawn("ffmpeg", [
    "-hide_banner",
    "-nostdin",
    "-loglevel",
    "error",
    "-y",
    "-i",
    audioPath,
    "-vn",
    "-af",
    filter,
    "-c:a",
    "libmp3lame",
    "-q:a",
    "2",
    outputPath,
  ]);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim().split(/\r?\n/).slice(-12).join("\n");
    userError(
      `ffmpeg could not write ${rel(outputPath)} (${format3(start)}s–${format3(end)}s).` +
        (detail ? `\n${detail}` : "")
    );
  }
}

function removeStaleClips(directory, language, keep) {
  if (!fs.existsSync(directory)) return;
  const prefix = `${language} - `;
  for (const name of fs.readdirSync(directory)) {
    if (!name.startsWith(prefix) || !name.toLowerCase().endsWith(".mp3")) continue;
    if (!keep.has(name)) fs.unlinkSync(path.join(directory, name));
  }
}

function notEnoughPauses(language, found, needed, noise, minSilence) {
  userError(
    `${language}: found ${found} internal pause${found === 1 ? "" : "s"}, but ${needed + 1} lines need ${needed} cut points.\n` +
      `A pause has to last at least ${minSilence}s, and the audio has to fall below ${noise}. ` +
      "Quiet at the very start and end of the file is not used as a cut.\n" +
      "To find more pauses, try a shorter minimum or a noise level closer to zero, for example:\n" +
      `  node split.js --lang ${language.toLowerCase()} --min-silence=0.2 --noise=-30dB`
  );
}

function processLanguage(language, options) {
  requirePair(language);
  const name = displayName(language.stem);
  const { lines, notes } = readScript(language.txt);
  const weights = lines.map((line) => speechChars(line));
  const audioDuration = probeDuration(language.mp3);
  const log = detectSilences(language.mp3, options.noise, options.minSilence);
  const merged = mergeSilences(parseSilenceLog(log, audioDuration));
  const classified = classifySilences(merged, audioDuration);
  const minimumPauses = Math.max(0, lines.length - 1);
  let { speechStart, speechEnd, pauses } = trimEdgeBlips(
    classified.speechStart,
    classified.speechEnd,
    classified.pauses,
    minimumPauses
  );

  const needed = Math.max(0, lines.length - 1);
  const outputDir = path.join(OUTPUT_DIR, name);
  fs.mkdirSync(outputDir, { recursive: true });
  const detectedPath = path.join(outputDir, "cuts.detected.json");

  if (pauses.length < needed) {
    writeDetected(detectedPath, {
      note: "Not enough pauses to choose one cut between every pair of lines. cuts is empty; silences lists what was found.",
      language: name,
      audio: rel(language.mp3),
      script: rel(language.txt),
      audioDuration: round3(audioDuration),
      lineCount: lines.length,
      noise: options.noise,
      minSilence: options.minSilence,
      padding: PADDING_SECONDS,
      speechStart: round3(Math.max(0, Math.min(speechStart, audioDuration))),
      speechEnd: round3(Math.max(0, Math.min(speechEnd, audioDuration))),
      cuts: [],
      silences: pauses.map((silence) => ({
        index: silence.index,
        start: round3(silence.start),
        end: round3(silence.end),
        duration: round3(silence.duration),
      })),
    });
    notEnoughPauses(name, pauses.length, needed, options.noise, options.minSilence);
  }

  if (!(speechEnd > speechStart)) {
    speechStart = 0;
    speechEnd = audioDuration;
  }

  const autoCuts = chooseCutSilences(
    pauses,
    speechStart,
    speechEnd,
    weights,
    options.minSilence
  );

  writeDetected(detectedPath, {
    note: "Copy this file to cuts.json and edit cuts if a boundary is wrong. Each cut is a pause. The audio is split in the middle of that pause, leaving about 0.15s of quiet around the words. Edit start and end; cut is the midpoint, for reference. silences lists every internal pause you can copy from.",
    language: name,
    audio: rel(language.mp3),
    script: rel(language.txt),
    audioDuration: round3(audioDuration),
    lineCount: lines.length,
    noise: options.noise,
    minSilence: options.minSilence,
    padding: PADDING_SECONDS,
    speechStart: round3(speechStart),
    speechEnd: round3(speechEnd),
    cuts: autoCuts.map((silence, index) => cutRecord(silence, index + 1)),
    silences: pauses.map((silence) => ({
      index: silence.index,
      start: round3(silence.start),
      end: round3(silence.end),
      duration: round3(silence.duration),
    })),
  });

  const overridePath = path.join(outputDir, "cuts.json");
  let cuts = autoCuts;
  let usingOverride = false;
  if (fs.existsSync(overridePath)) {
    const override = loadOverride(overridePath, lines.length, audioDuration);
    cuts = override.cuts;
    if (override.speechWindow) {
      speechStart = override.speechWindow.speechStart;
      speechEnd = override.speechWindow.speechEnd;
    }
    usingOverride = true;
  }

  const ranges = buildClipRanges(lines.length, cuts, audioDuration, speechStart, speechEnd);
  const clips = applyWarnings(lines, ranges, merged, weights);
  const reportPath = path.join(outputDir, "report.csv");
  writeReport(reportPath, name, clips);

  const filenames = clips.map((_clip, index) => clipFileName(name, index, clips.length));
  if (!options.dryRun) {
    console.log(`Encoding ${clips.length} ${name} clips...`);
    filenames.forEach((filename, index) => {
      encodeClip(language.mp3, path.join(outputDir, filename), clips[index].start, clips[index].end);
      const done = index + 1;
      if (done === clips.length || done % 10 === 0) {
        console.log(`  ${done}/${clips.length}`);
      }
    });
    removeStaleClips(outputDir, name, new Set(filenames));
  }

  const flagged = clips
    .map((clip, index) => ({ clip, number: index }))
    .filter((item) => item.clip.warning);
  const pauseLengths = cuts.map((cut) => cut.end - cut.start);

  console.log("");
  console.log(name);
  for (const note of notes) console.log(`  Note: ${note}`);
  console.log(`  Script lines: ${lines.length}`);
  console.log(`  Clips: ${clips.length}`);
  console.log(`  Internal pauses: ${pauses.length}`);
  console.log(
    `  Timeline: ${format3(clips[0].start)}s – ${format3(clips[clips.length - 1].end)}s (audio ${format3(audioDuration)}s)`
  );
  if (pauseLengths.length) {
    console.log(
      `  Cut pauses: shortest ${Math.min(...pauseLengths).toFixed(2)}s, median ${median(pauseLengths).toFixed(2)}s, longest ${Math.max(...pauseLengths).toFixed(2)}s`
    );
  }
  if (usingOverride) console.log(`  Cuts: ${rel(overridePath)} (override)`);
  console.log(`  Flagged clips: ${flagged.length ? flagged.length : "none"}`);
  for (const item of flagged) {
    console.log(`    ${String(item.number).padStart(2, "0")}  ${item.clip.warning}`);
    console.log(`        ${preview(item.clip.text)}`);
  }
  console.log(`  Report: ${rel(reportPath)}`);
  console.log(`  Detected cuts: ${rel(detectedPath)}`);
  if (options.dryRun) {
    console.log(`  Audio: not written (--dry-run)`);
  } else {
    console.log(`  Audio: ${rel(outputDir)}/${filenames[0]} ... ${filenames[filenames.length - 1]}`);
  }

  return { lines: lines.length, clips: clips.length, flagged: flagged.length };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    return;
  }

  assertTools();
  const selected = selectLanguages(discoverLanguages(), options.langs);
  for (const language of selected) requirePair(language);
  console.log(
    `Noise ${options.noise}, minimum pause ${options.minSilence}s, padding ${PADDING_SECONDS}s.`
  );

  const totals = [];
  for (const language of selected) totals.push(processLanguage(language, options));

  const lines = totals.reduce((sum, item) => sum + item.lines, 0);
  const clips = totals.reduce((sum, item) => sum + item.clips, 0);
  const flagged = totals.reduce((sum, item) => sum + item.flagged, 0);
  console.log("");
  console.log(
    `Done. ${selected.length} language${selected.length === 1 ? "" : "s"}, ${lines} script lines, ${clips} clips, ${flagged} flagged.`
  );
}

try {
  main();
} catch (error) {
  if (error && error.userError) {
    console.error(`\n${error.message}\n`);
    process.exitCode = 1;
  } else {
    console.error(error);
    process.exitCode = 1;
  }
}
