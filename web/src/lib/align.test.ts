import { describe, expect, it } from "vitest";
import {
  buildClipRanges,
  chooseCutSilences,
  classifySilences,
  mergeSilences,
  parseScriptLines,
  parseSilenceLog,
  planSplits,
  speechChars,
  warningsForClips,
  type Silence,
} from "./align";
import { mergeWithNext, slideCut, splitClip, type RangeClip } from "./edit";

function silence(start: number, end: number, index?: number): Silence {
  return { start, end, duration: end - start, index };
}

describe("silence log", () => {
  it("keeps an unfinished pause as trailing silence", () => {
    const log = [
      "silence_start: 0",
      "silence_end: 0.5 | silence_duration: 0.5",
      "silence_start: 2",
      "silence_end: 2.4 | silence_duration: 0.4",
      "silence_start: 9.7",
    ].join("\n");
    const parsed = parseSilenceLog(log, 10);
    expect(parsed).toHaveLength(3);
    expect(parsed[2].end).toBe(10);
    const classified = classifySilences(parsed, 10);
    expect(classified.speechStart).toBe(0.5);
    expect(classified.speechEnd).toBe(9.7);
    expect(classified.pauses.map((pause) => pause.start)).toEqual([2]);
  });

  it("merges pauses that almost touch", () => {
    const merged = mergeSilences([silence(1, 1.2), silence(1.21, 1.5), silence(3, 3.4)]);
    expect(merged).toHaveLength(2);
    expect(merged[0].end).toBe(1.5);
  });
});

describe("dynamic programming", () => {
  it("picks the longer pause when both splits fit the text the same", () => {
    const cuts = chooseCutSilences(
      [silence(2, 2.4, 0), silence(4.4, 5.4, 1)],
      0,
      7.4,
      [3, 3],
      0.3,
    );
    expect(cuts.map((cut) => cut.start)).toEqual([4.4]);
  });

  it("keeps a line together when cutting at a long pause would split it in half", () => {
    const cuts = chooseCutSilences(
      [silence(2, 3.5, 0), silence(5.5, 6, 1), silence(8, 8.4, 2)],
      0,
      10.4,
      [4, 4],
      0.3,
    );
    expect(cuts.map((cut) => cut.start)).toEqual([5.5]);
  });

  it("uses every pause when each piece is its own line", () => {
    const cuts = chooseCutSilences([silence(1, 1.4, 0), silence(2, 2.5, 1)], 0, 4, [1, 1, 1], 0.3);
    expect(cuts.map((cut) => cut.start)).toEqual([1, 2]);
  });
});

describe("clip ranges", () => {
  it("keeps padding inside the pause and centers the discarded gap", () => {
    const ranges = buildClipRanges(2, [silence(1, 2)], 10, 0.4, 9.5, 0.15);
    expect(ranges[0]).toMatchObject({ start: 0.25, end: 1.15 });
    expect(ranges[1]).toMatchObject({ start: 1.85, end: 9.65 });
  });

  it("meets in the middle of a short pause", () => {
    const ranges = buildClipRanges(2, [silence(5, 5.2)], 8, 0, 8, 0.15);
    expect(ranges[0].end).toBe(5.1);
    expect(ranges[1].start).toBe(5.1);
  });
});

describe("planSplits", () => {
  it("splits audio-only recordings at every internal pause", () => {
    const log = ["silence_start: 1", "silence_end: 1.5 | silence_duration: 0.5", "silence_start: 3", "silence_end: 3.4 | silence_duration: 0.4"].join(
      "\n",
    );
    const plan = planSplits({ log, audioDuration: 5, lines: null, minSilence: 0.3, padding: 0.15 });
    expect(plan.clips).toHaveLength(3);
    expect(plan.clips.every((clip) => clip.text === "")).toBe(true);
  });

  it("stops when the script needs more cuts than there are pauses", () => {
    const log = "silence_start: 1\nsilence_end: 1.5 | silence_duration: 0.5";
    expect(() =>
      planSplits({
        log,
        audioDuration: 4,
        lines: ["one", "two", "three", "four"],
        minSilence: 0.3,
        padding: 0.15,
      }),
    ).toThrow(/need 3 cuts/);
  });
});

describe("warnings and script text", () => {
  it("flags a clip that is much shorter or longer than its text", () => {
    const warnings = warningsForClips(
      [
        { start: 0, end: 1, text: "one" },
        { start: 1.2, end: 7.2, text: "two" },
      ],
      [],
    );
    expect(warnings[0]).toMatch(/Short for its text/);
    expect(warnings[1]).toMatch(/Long for its text/);
  });

  it("counts Tamil letters and skips blank lines", () => {
    expect(speechChars("அடுத்து")).toBeGreaterThanOrEqual(3);
    expect(speechChars("a b")).toBe(2);
    expect(parseScriptLines("\n one \n\ntwo\n")).toEqual(["one", "two"]);
  });
});

describe("editing cuts", () => {
  const clips: RangeClip[] = [
    { id: "a", start: 0, end: 1, text: "one", name: "English - 01.mp3", renamed: false, warning: "" },
    { id: "b", start: 1.4, end: 3, text: "two", name: "English - 02.mp3", renamed: false, warning: "" },
  ];

  it("slides a cut without changing the gap", () => {
    const moved = slideCut(clips, 0, 2, 8);
    expect(moved[0].end).toBe(1.8);
    expect(moved[1].start).toBe(2.2);
  });

  it("merges a clip with the next one", () => {
    const merged = mergeWithNext(clips, 0);
    expect(merged).toHaveLength(1);
    expect(merged[0].end).toBe(3);
    expect(merged[0].text).toBe("one\ntwo");
  });

  it("splits a clip at the playhead", () => {
    const split = splitClip(clips, 1, 2, "c");
    expect(split?.map((clip) => [clip.start, clip.end])).toEqual([
      [0, 1],
      [1.4, 2],
      [2, 3],
    ]);
    expect(split?.[2].text).toBe("");
  });
});
