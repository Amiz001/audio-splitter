import { round3, warningsForClips, type Silence } from "./align";

export type RangeClip = {
  id: string;
  start: number;
  end: number;
  text: string;
  name: string;
  renamed: boolean;
  warning: string;
};

export function refreshWarnings(clips: RangeClip[], silences: Silence[], scriptMode: boolean): RangeClip[] {
  if (!scriptMode) return clips.map((clip) => ({ ...clip, warning: "" }));
  const warnings = warningsForClips(clips, silences);
  return clips.map((clip, index) => ({ ...clip, warning: warnings[index] ?? "" }));
}

export function slideCut(clips: RangeClip[], index: number, time: number, audioDuration: number): RangeClip[] {
  if (index < 0 || index >= clips.length - 1) return clips;
  const next = clips.map((clip) => ({ ...clip }));
  const left = next[index];
  const right = next[index + 1];
  const gap = Math.max(0, right.start - left.end);
  const minEnd = Math.max(left.start + 0.1, index === 0 ? 0 : next[index - 1].end);
  const maxStart = Math.min(right.end - 0.1, index + 2 >= next.length ? audioDuration : next[index + 2].start);
  let end = time - gap / 2;
  let start = end + gap;
  if (end < minEnd) {
    end = minEnd;
    start = end + gap;
  }
  if (start > maxStart) {
    start = maxStart;
    end = start - gap;
  }
  if (!(end > left.start) || !(start < right.end) || start < end) {
    const mid = round3((left.start + right.end) / 2);
    left.end = mid;
    right.start = mid;
  } else {
    left.end = round3(Math.min(audioDuration, Math.max(0, end)));
    right.start = round3(Math.min(audioDuration, Math.max(0, start)));
  }
  return next;
}

export function resizeClip(
  clips: RangeClip[],
  index: number,
  start: number,
  end: number,
  audioDuration: number,
): RangeClip[] {
  if (index < 0 || index >= clips.length) return clips;
  const prevEnd = index === 0 ? 0 : clips[index - 1].end;
  const nextStart = index === clips.length - 1 ? audioDuration : clips[index + 1].start;
  let nextStartTime = round3(Math.min(audioDuration, Math.max(0, start)));
  let nextEndTime = round3(Math.min(audioDuration, Math.max(0, end)));
  if (nextStartTime < prevEnd) nextStartTime = round3(prevEnd);
  if (nextEndTime > nextStart) nextEndTime = round3(nextStart);
  if (!(nextEndTime > nextStartTime + 0.05)) return clips;
  return clips.map((clip, clipIndex) =>
    clipIndex === index ? { ...clip, start: nextStartTime, end: nextEndTime } : clip,
  );
}

export function mergeWithNext(clips: RangeClip[], index: number): RangeClip[] {
  if (index < 0 || index >= clips.length - 1) return clips;
  const left = clips[index];
  const right = clips[index + 1];
  const text = [left.text, right.text].filter((part) => part.trim()).join("\n");
  const merged: RangeClip = {
    ...left,
    end: right.end,
    text,
    renamed: left.renamed,
  };
  return [...clips.slice(0, index), merged, ...clips.slice(index + 2)];
}

export function splitClip(clips: RangeClip[], index: number, time: number, newId: string): RangeClip[] | null {
  const clip = clips[index];
  if (!clip) return null;
  if (time <= clip.start + 0.08 || time >= clip.end - 0.08) return null;
  const cut = round3(time);
  const first: RangeClip = { ...clip, end: cut };
  const second: RangeClip = {
    ...clip,
    id: newId,
    start: cut,
    text: "",
    renamed: false,
    warning: "",
  };
  return [...clips.slice(0, index), first, second, ...clips.slice(index + 1)];
}
