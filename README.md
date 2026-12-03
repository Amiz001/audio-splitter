# Audio splitter

Split one dialog recording into a clip per script line. The cut points come from the pauses in the audio, not from a fixed clock.

Two ways to run it:

- `split.js` is a Node script. It needs ffmpeg on your machine.
- `web/` is the same cut logic in the browser. It does not need ffmpeg installed.

No API keys. The browser build does the work on your computer.

Clip numbers are not the same in the two tools. The command-line script starts at `00` (`English - 00.mp3`). The browser starts at `01` (`English - 01.mp3`).

## Sample

`input/sample.mp3` is a few seconds of tones and pauses. `input/sample.txt` has one line per clip.

```bash
node split.js --lang sample
```

That writes `output/Sample/`. Real recordings are not in this repository. Put your own pair next to the sample:

```text
input/tamil.mp3
input/tamil.txt
```

The names must match. A file named `input/sinhala.mp3` is read as English, and `--lang english` uses that pair when `input/english.mp3` is not there. The clips are still named `English - 00.mp3`.

## Command line

Install [Node.js](https://nodejs.org/) 18 or newer, and ffmpeg (it includes ffprobe). Open a new terminal after installing so PATH updates.

- Windows: `winget install Gyan.FFmpeg`
- macOS: `brew install ffmpeg`
- Ubuntu: `sudo apt install ffmpeg`

```bash
node -v
ffmpeg -version
ffprobe -version
```

From this folder:

```bash
node split.js
node split.js --lang sample
node split.js --lang tamil
node split.js --lang english,tamil
node split.js --dry-run
node split.js --noise=-30dB --min-silence=0.2
```

In PowerShell, keep the noise value attached to the flag (`--noise=-35dB`). A bare `-35dB` is treated as its own argument.

`--lang` takes one name, a comma-separated list, or repeated flags. With no `--lang`, every complete pair in `input/` is split. The script reads `input/` next to `split.js`, so the working directory does not matter.

The script file is UTF-8. A leading BOM is fine. Blank lines are skipped. Each remaining line is one clip, top to bottom. A line may be two spoken sentences. A pause inside that line is not a cut by itself.

| Option | Default | Meaning |
| --- | --- | --- |
| `--lang` | every complete pair in `input/` | Language stem, such as `sample` or `tamil` |
| `--noise` | `-35dB` | silencedetect noise floor. Closer to zero finds more pauses (`-30dB`). More negative is stricter (`-45dB`). |
| `--min-silence` | `0.3` | Shortest pause, in seconds, that can become a cut. |
| `--dry-run` | off | Write `report.csv` and `cuts.detected.json` only. No MP3 clips. |

A 47-line Tamil script produces:

```text
output/Tamil/Tamil - 00.mp3
output/Tamil/Tamil - 01.mp3
...
output/Tamil/Tamil - 46.mp3
output/Tamil/report.csv
output/Tamil/cuts.detected.json
```

The first clip is `00`. Numbers are zero-padded to at least two digits. Clips are re-encoded with `libmp3lame -q:a 2`.

`report.csv` is UTF-8 with a byte order mark so Excel opens Tamil text correctly.

| Column | Meaning |
| --- | --- |
| `clip_number` | Clip number, starting at 0 |
| `filename` | Clip file name |
| `start` | Start time in the source file, seconds |
| `end` | End time in the source file, seconds |
| `duration` | `end - start` |
| `script_text` | The script line |
| `warning` | Empty, or a note that the clip is short or long for its text |

The console summary prints the line count, the clip count, and every flagged clip. `output/` is gitignored. Generated clips stay on your machine.

### How the cuts are chosen

1. ffmpeg `silencedetect` lists quiet gaps.
2. The gap at the start of the file and the gap at the end are ignored.
3. For N lines the script chooses exactly N − 1 of the remaining gaps. It does not cut at every gap, because a line can contain two sentences and a pause.
4. Dynamic programming scores each placement. Spoken time in a clip should match that line's share of the script. The share is the line's character count divided by the total for that language only. Characters are Unicode graphemes, ignoring whitespace, so a Tamil letter is not split into pieces. When two placements fit about equally, the longer pauses win.
5. Each chosen pause is cut in the middle. The clip keeps about 0.15 seconds of that pause so the first and last word are not clipped. The rest of a long pause is dropped. A pause shorter than 0.30 seconds is split at its midpoint, so the cut never eats into the words.
6. The first clip also keeps about 0.15 seconds of any leading quiet, and the last clip keeps about 0.15 seconds of any trailing quiet.

A clip is flagged when its spoken time (silence removed) is under 60% or over 170% of the time its text should take, and the difference is at least 0.45 seconds. The warning is a review hint, not a failed run.

### Correcting a cut

Automatic cuts are always written to `output/<Language>/cuts.detected.json`.

1. Copy that file to `output/<Language>/cuts.json`.
2. Edit the `cuts` array. Each object is one pause between lines. Change `start` and `end`. `cut` is the midpoint and is only there to read.
3. You can replace an entry with a pause from the `silences` list, or replace the whole `cuts` array with exact split times: `[12.4, 18.9, 25.1]`. An exact time is the boundary between two clips.
4. Run the same command again. If `cuts.json` exists, those timestamps are used instead of the automatic choice. `cuts.detected.json` is still refreshed from the latest detection.
5. Delete `cuts.json` to go back to automatic cuts.

`cuts.json` needs one cut between each pair of lines. A 47-line script needs 46 cuts. Times are seconds from the start of the source MP3. Optional `speechStart` and `speechEnd` trim the first and last clip.

### When the script stops

- **ffmpeg or ffprobe is missing.** Install ffmpeg, open a new terminal, and run `ffmpeg -version`.
- **An input file is missing.** Each language needs both the `.mp3` and the `.txt`.
- **There are fewer internal pauses than N − 1.** The pauses it did find are saved in `cuts.detected.json`. Run again with a shorter minimum or a noise level closer to zero:

```bash
node split.js --lang sample --min-silence=0.2 --noise=-30dB
```

If a few clips are flagged, listen at the `start` time in the source file, then fix those entries in `cuts.json`.

## Browser

From `web/`:

```bash
cd web
npm install
npm run dev
npm test
npm run build
npm run preview
```

`npm run dev` serves the editor at the address Vite prints, usually `http://localhost:5173`. `npm run build` typechecks and writes `web/dist`. `npm run preview` serves that build. `npm test` checks the cut picker.

Drop one MP3, WAV, or M4A file, or use Browse. A script is optional: upload a `.txt` or paste text, one clip per line. Set a name prefix such as `English`, then choose Analyze.

- With a script, the editor places exactly one cut between each line.
- With no script, it splits at every pause longer than the minimum.

Review the waveform, drag a cut, play a clip, rename it, merge it with the next clip, or split at the playhead. Space plays and pauses. Download one clip, or download every clip plus `report.csv` as a zip file.

Silence threshold defaults to -35 dB, minimum pause to 0.3 seconds, and padding to 0.15 seconds. Files up to 100 MB can be processed in the browser. Longer recordings should use `node split.js`.
