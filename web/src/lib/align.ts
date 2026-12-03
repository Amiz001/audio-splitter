/**
 * Pause alignment used by the command-line splitter.
 * For N script lines this chooses exactly N-1 pauses with dynamic programming.
 * Spoken time should match each line's share of the character count.
 * When two placements are close, the longer pause wins.
 */

export const SILENCE_WEIGHT = 0.08;
export const SHORT_RATIO = 0.6;
export const LONG_RATIO = 1.7;
export const MIN_FLAG_SECONDS = 0.45;
const EDGE_SECONDS = 0.05;

export class AlignError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AlignError";
  }
}

export type Silence = {
  start: number;
  end: number;
  duration: number;
  index?: number;
};

export type PlannedClip = {
  start: number;
  end: number;
  duration: number;
  text: string;
  warning: string;
};

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function parseScriptLines(text: string): string[] {
  let source = text;
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  const lines: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (line) lines.push(line);
  }
  return lines;
}

export function speechChars(text: string): number {
  const compact = text.replace(/\s+/gu, "");
  if (!compact) return 1;
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    let count = 0;
    for (const _part of segmenter.segment(compact)) count += 1;
    return Math.max(1, count);
  }
  return Math.max(1, Array.from(compact).length);
}

export function parseSilenceLog(log: string, audioDuration: number): Silence[] {
  const silences: Silence[] = [];
  let pendingStart: number | null = null;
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

export function mergeSilences(silences: Silence[]): Silence[] {
  const sorted = [...silences].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Silence[] = [];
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

export function classifySilences(silences: Silence[], audioDuration: number) {
  let speechStart = 0;
  let speechEnd = audioDuration;
  const internal: Silence[] = [];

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
    (silence) => silence.end > speechStart + 0.01 && silence.start < speechEnd - 0.01,
  );
  pauses.forEach((silence, index) => {
    silence.index = index;
  });
  return { speechStart, speechEnd, pauses };
}

export function trimEdgeBlips(
  speechStart: number,
  speechEnd: number,
  pauses: Silence[],
  minimumPauses: number,
) {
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

export function chooseCutSilences(
  silences: Silence[],
  speechStart: number,
  speechEnd: number,
  weights: number[],
  minSilence: number,
): Silence[] {
  const lineCount = weights.length;
  if (lineCount <= 1) return [];

  const pieceCount = silences.length + 1;
  const pieceDur: number[] = [];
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

  function speechBetween(startPiece: number, endPiece: number) {
    return prefix[endPiece + 1] - prefix[startPiece];
  }

  function segmentCost(lineIndex: number, startPiece: number, endPiece: number, isLast: boolean) {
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
    throw new AlignError("Could not align the script lines to the detected pauses.");
  }

  const segments: { startPiece: number; endPiece: number }[] = [];
  let endPiece = pieceCount - 1;
  for (let line = lineCount; line >= 1; line--) {
    const startPiece = back[line][endPiece];
    if (startPiece < 0) throw new AlignError("Could not align the script lines to the detected pauses.");
    segments.push({ startPiece, endPiece });
    endPiece = startPiece - 1;
  }
  segments.reverse();

  return segments.slice(0, -1).map((segment) => ({ ...silences[segment.endPiece] }));
}

export function buildClipRanges(
  lineCount: number,
  cuts: Silence[],
  audioDuration: number,
  speechStart: number,
  speechEnd: number,
  padding: number,
) {
  const expectedCuts = Math.max(0, lineCount - 1);
  if (cuts.length !== expectedCuts) {
    throw new AlignError(`Expected ${expectedCuts} cuts for ${lineCount} lines, but got ${cuts.length}.`);
  }

  const ranges: { start: number; end: number; duration: number }[] = [];
  for (let i = 0; i < lineCount; i++) {
    const previous = i === 0 ? null : cuts[i - 1];
    const next = i === lineCount - 1 ? null : cuts[i];
    let start: number;
    let end: number;

    if (previous) {
      const allow = Math.min(padding, Math.max(0, (previous.end - previous.start) / 2));
      start = previous.end - allow;
    } else {
      start = speechStart - padding;
    }

    if (next) {
      const allow = Math.min(padding, Math.max(0, (next.end - next.start) / 2));
      end = next.start + allow;
    } else {
      end = speechEnd + padding;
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
      throw new AlignError(
        `Clip ${String(i + 1).padStart(2, "0")} has no audio. The pauses are too close together.`,
      );
    }
  }
  return ranges;
}

export function speechInside(range: { start: number; end: number }, silences: Silence[]): number {
  let silent = 0;
  const span = range.end - range.start;
  for (const silence of silences) {
    const start = Math.max(range.start, silence.start);
    const end = Math.min(range.end, silence.end);
    if (end > start) silent += end - start;
  }
  return Math.max(0, span - silent);
}

export function durationWarning(text: string, speech: number, expected: number): string {
  if (!text.trim()) return "";
  const ratio = expected > 0.05 ? speech / expected : 1;
  const difference = Math.abs(speech - expected);
  if (expected > 0.05 && difference >= MIN_FLAG_SECONDS && ratio < SHORT_RATIO) {
    return `Short for its text (speech ${speech.toFixed(2)}s, expected about ${expected.toFixed(2)}s).`;
  }
  if (expected > 0.05 && difference >= MIN_FLAG_SECONDS && ratio > LONG_RATIO) {
    return `Long for its text (speech ${speech.toFixed(2)}s, expected about ${expected.toFixed(2)}s).`;
  }
  return "";
}

export function warningsForClips(
  clips: { start: number; end: number; text: string }[],
  silences: Silence[],
): string[] {
  const weights = clips.map((clip) => speechChars(clip.text));
  const speeches = clips.map((clip) => speechInside(clip, silences));
  const totalSpeech = speeches.reduce((sum, seconds) => sum + seconds, 0);
  const totalChars = weights.reduce((sum, weight) => sum + weight, 0);
  return clips.map((clip, index) => {
    const notes: string[] = [];
    if (clip.text.trim() && !/\p{L}|\p{N}/u.test(clip.text)) {
      notes.push("This line has no letters or numbers.");
    }
    const expected = totalChars > 0 ? (totalSpeech * weights[index]) / totalChars : 0;
    const durationNote = durationWarning(clip.text, speeches[index], expected);
    if (durationNote) notes.push(durationNote);
    return notes.join(" ");
  });
}

export function planSplits(options: {
  log: string;
  audioDuration: number;
  lines: string[] | null;
  minSilence: number;
  padding: number;
}): { clips: PlannedClip[]; silences: Silence[] } {
  const { audioDuration, minSilence, padding } = options;
  const lines = options.lines && options.lines.length > 0 ? options.lines : null;
  const merged = mergeSilences(parseSilenceLog(options.log, audioDuration));
  const classified = classifySilences(merged, audioDuration);
  const needed = lines ? Math.max(0, lines.length - 1) : 0;
  let { speechStart, speechEnd, pauses } = trimEdgeBlips(
    classified.speechStart,
    classified.speechEnd,
    classified.pauses,
    needed,
  );

  if (lines && pauses.length < needed) {
    throw new AlignError(
      `Found ${pauses.length} pause${pauses.length === 1 ? "" : "s"} inside the speech, but ${lines.length} lines need ${needed} cuts. Lower the minimum pause, or move the silence threshold closer to zero (for example -30 dB).`,
    );
  }

  if (!(speechEnd > speechStart)) {
    speechStart = 0;
    speechEnd = audioDuration;
  }

  const cuts = lines
    ? chooseCutSilences(
        pauses,
        speechStart,
        speechEnd,
        lines.map((line) => speechChars(line)),
        minSilence,
      )
    : pauses;

  const count = lines ? lines.length : cuts.length + 1;
  const ranges = buildClipRanges(count, cuts, audioDuration, speechStart, speechEnd, padding);
  const texts = lines ?? ranges.map(() => "");
  const warnings = lines ? warningsForClips(ranges.map((range, index) => ({ ...range, text: texts[index] })), merged) : ranges.map(() => "");

  return {
    silences: merged,
    clips: ranges.map((range, index) => ({
      ...range,
      text: texts[index] ?? "",
      warning: warnings[index] ?? "",
    })),
  };
}
