import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  Download,
  FileAudio,
  FolderOpen,
  LoaderCircle,
  Pause,
  Play,
  ScanSearch,
  Scissors,
  Upload,
} from "lucide-react";
import JSZip from "jszip";
import { parseScriptLines } from "./lib/align";
import { mergeWithNext, refreshWarnings, resizeClip, slideCut, splitClip, type RangeClip } from "./lib/edit";
import {
  MAX_AUDIO_BYTES,
  clipFileName,
  extensionOf,
  formatBytes,
  formatClock,
  isSupportedAudio,
  sanitizePrefix,
  tooLargeMessage,
  uniqueFileName,
} from "./lib/names";
import { buildReportCsv } from "./lib/report";
import { useProcessor } from "./hooks/useProcessor";
import { ClipList } from "./components/ClipList";
import { WaveformEditor, type WaveformApi } from "./components/WaveformEditor";
import type { Silence } from "./lib/align";

type Phase = "ready" | "analyzing" | "review" | "exporting";

function prefixFromName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]+$/, "");
  if (stem.toLowerCase() === "sinhala") return "English";
  const words = stem.replace(/[_-]+/g, " ").trim();
  if (!words) return "Clip";
  return words.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Something went wrong while processing the audio.";
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readSettings(noiseText: string, minText: string, padText: string) {
  const noise = Number(noiseText.replace(/db/i, "").trim());
  if (!Number.isFinite(noise) || noise > -1 || noise < -90) {
    throw new Error("Silence threshold must be a negative number, such as -35.");
  }
  const minSilence = Number(minText);
  if (!Number.isFinite(minSilence) || minSilence < 0.05 || minSilence > 5) {
    throw new Error("Minimum pause must be between 0.05 and 5 seconds.");
  }
  const padding = Number(padText);
  if (!Number.isFinite(padding) || padding < 0 || padding > 1) {
    throw new Error("Padding must be between 0 and 1 second.");
  }
  return { noise, minSilence, padding };
}

export function App() {
  const { request, progress } = useProcessor();
  const waveRef = useRef<WaveformApi>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const scriptInputRef = useRef<HTMLInputElement>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [prefix, setPrefix] = useState("English");
  const [prefixTouched, setPrefixTouched] = useState(false);
  const [scriptText, setScriptText] = useState("");
  const [scriptName, setScriptName] = useState("");
  const [noiseText, setNoiseText] = useState("-35");
  const [minText, setMinText] = useState("0.3");
  const [padText, setPadText] = useState("0.15");
  const [phase, setPhase] = useState<Phase>("ready");
  const [error, setError] = useState("");
  const [clips, setClips] = useState<RangeClip[]>([]);
  const [silences, setSilences] = useState<Silence[]>([]);
  const [scriptMode, setScriptMode] = useState(false);
  const [audioDuration, setAudioDuration] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [analyzedKey, setAnalyzedKey] = useState<string | null>(null);

  const lines = useMemo(() => parseScriptLines(scriptText), [scriptText]);
  const busy = phase === "analyzing" || phase === "exporting";
  const durationLimit = Math.max(audioDuration, mediaDuration);
  const settingsKey = `${scriptText}\n${noiseText}\n${minText}\n${padText}`;
  const stale = analyzedKey !== null && analyzedKey !== settingsKey && clips.length > 0;

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  useEffect(() => {
    setClips((current) =>
      current.map((clip, index) =>
        clip.renamed ? clip : { ...clip, name: clipFileName(prefix, index, current.length) },
      ),
    );
  }, [prefix]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.code !== "Space" || event.repeat) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.isContentEditable) return;
      const tag = target.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "A") return;
      if (tag === "BUTTON" && !target.hasAttribute("data-cut-handle")) return;
      if (!waveRef.current) return;
      event.preventDefault();
      waveRef.current.toggle();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function applyClips(next: RangeClip[]) {
    const named = next.map((clip, index) => ({
      ...clip,
      name: clip.renamed ? clip.name : clipFileName(prefix, index, next.length),
    }));
    setClips(refreshWarnings(named, silences, scriptMode));
  }

  function acceptAudio(file: File) {
    if (file.size === 0) {
      setError("This audio file is empty.");
      return;
    }
    if (file.size > MAX_AUDIO_BYTES) {
      setError(tooLargeMessage(file.size));
      return;
    }
    if (!isSupportedAudio(file)) {
      setError("This file type is not supported. Use an MP3, WAV, or M4A file.");
      return;
    }
    setAudioFile(file);
    setAudioUrl(URL.createObjectURL(file));
    if (!prefixTouched) setPrefix(prefixFromName(file.name));
    setClips([]);
    setSilences([]);
    setScriptMode(false);
    setAudioDuration(0);
    setMediaDuration(0);
    setPlayhead(0);
    setPlaying(false);
    setPlayingId(null);
    setSelectedId(null);
    setAnalyzedKey(null);
    setPhase("ready");
    setError("");
  }

  async function acceptScript(file: File) {
    const text = await file.text();
    if (parseScriptLines(text).length === 0) {
      setError("That script has no lines. Add one line per clip.");
      return;
    }
    setScriptText(text.replace(/^\uFEFF/, ""));
    setScriptName(file.name);
    setError("");
  }

  function takeFiles(files: File[]) {
    const audio = files.find((file) => isSupportedAudio(file));
    const text = files.find((file) => extensionOf(file.name) === "txt" || file.type.startsWith("text/plain"));
    if (!audio && !text && files.length > 0) {
      setError("This file type is not supported. Use an MP3, WAV, or M4A file.");
      return;
    }
    if (text && !audio && !audioFile) {
      setError("Add an audio file before the script.");
      return;
    }
    if (audio) acceptAudio(audio);
    if (text) void acceptScript(text);
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    takeFiles([...event.dataTransfer.files]);
  }

  async function analyze() {
    if (!audioFile || busy) return;
    let settings: { noise: number; minSilence: number; padding: number };
    try {
      settings = readSettings(noiseText, minText, padText);
    } catch (error) {
      setError(errorText(error));
      return;
    }
    const provided = scriptText.trim().length > 0;
    if (provided && lines.length === 0) {
      setError("The script has no lines. Put one clip on each line, or clear the script to split on every pause.");
      return;
    }
    setError("");
    setPhase("analyzing");
    try {
      const audio = await audioFile.arrayBuffer();
      const result = await request({
        type: "analyze",
        id: crypto.randomUUID(),
        audio,
        extension: extensionOf(audioFile.name),
        noiseDb: settings.noise,
        minSilence: settings.minSilence,
        padding: settings.padding,
        lines: lines.length > 0 ? lines : null,
      });
      if (result.type !== "analyzed") throw new Error("Could not read this audio file.");
      const next: RangeClip[] = result.clips.map((clip, index) => ({
        id: crypto.randomUUID(),
        start: clip.start,
        end: clip.end,
        text: clip.text,
        warning: clip.warning,
        renamed: false,
        name: clipFileName(prefix, index, result.clips.length),
      }));
      setSilences(result.silences);
      setScriptMode(lines.length > 0);
      setAudioDuration(result.audioDuration);
      setClips(refreshWarnings(next, result.silences, lines.length > 0));
      setSelectedId(next[0]?.id ?? null);
      setAnalyzedKey(settingsKey);
      setPhase("review");
    } catch (error) {
      setPhase(clips.length > 0 ? "review" : "ready");
      setError(errorText(error));
    }
  }

  async function exportClips(list: RangeClip[]) {
    const used = new Set<string>();
    const named = list.map((clip) => ({ ...clip, name: uniqueFileName(clip.name, used) }));
    const result = await request({
      type: "export",
      id: crypto.randomUUID(),
      clips: named.map((clip) => ({ name: clip.name, start: clip.start, end: clip.end })),
    });
    if (result.type !== "exported") throw new Error("Could not prepare the download.");
    return { named, files: result.files };
  }

  async function downloadAll() {
    if (clips.length === 0 || busy) return;
    setError("");
    setPhase("exporting");
    try {
      const { named, files } = await exportClips(clips);
      const zip = new JSZip();
      for (const file of files) zip.file(file.name, file.buffer, { compression: "STORE" });
      zip.file("report.csv", buildReportCsv(named));
      const blob = await zip.generateAsync({ type: "blob" });
      saveBlob(blob, `${sanitizePrefix(prefix)}.zip`);
      setPhase("review");
    } catch (error) {
      setPhase("review");
      setError(errorText(error));
    }
  }

  async function downloadOne(id: string) {
    const clip = clips.find((item) => item.id === id);
    if (!clip || busy) return;
    setError("");
    setPhase("exporting");
    try {
      const { files } = await exportClips([clip]);
      const file = files[0];
      if (!file) throw new Error(`Could not encode ${clip.name}.`);
      saveBlob(new Blob([file.buffer], { type: "audio/mpeg" }), file.name);
      setPhase("review");
    } catch (error) {
      setPhase("review");
      setError(errorText(error));
    }
  }

  function onSlide(index: number, time: number) {
    setClips((current) => refreshWarnings(slideCut(current, index, time, durationLimit), silences, scriptMode));
  }

  function onResize(id: string, start: number, end: number) {
    setClips((current) => {
      const index = current.findIndex((clip) => clip.id === id);
      if (index < 0) return current;
      return refreshWarnings(resizeClip(current, index, start, end, durationLimit), silences, scriptMode);
    });
  }

  function onMerge(id: string) {
    const index = clips.findIndex((clip) => clip.id === id);
    const next = mergeWithNext(clips, index);
    if (next === clips) return;
    setSelectedId(next[Math.min(index, next.length - 1)]?.id ?? null);
    applyClips(next);
  }

  function splitAtPlayhead() {
    const time = waveRef.current?.getTime() ?? playhead;
    const index = clips.findIndex((clip) => time > clip.start + 0.08 && time < clip.end - 0.08);
    if (index < 0) {
      setError("Move the playhead inside a clip, away from its edges, then split.");
      return;
    }
    const next = splitClip(clips, index, time, crypto.randomUUID());
    if (!next) return;
    setSelectedId(next[index + 1]?.id ?? null);
    applyClips(next);
    setError("");
  }

  function onRename(id: string, value: string) {
    setClips((current) =>
      current.map((clip, index) => {
        if (clip.id !== id) return clip;
        const trimmed = value.trim();
        if (!trimmed) return { ...clip, renamed: false, name: clipFileName(prefix, index, current.length) };
        const cleaned = sanitizePrefix(trimmed.replace(/\.mp3$/i, ""));
        return { ...clip, renamed: true, name: `${cleaned}.mp3` };
      }),
    );
  }

  function onPlay(id: string) {
    const clip = clips.find((item) => item.id === id);
    const api = waveRef.current;
    if (!clip || !api) return;
    setSelectedId(id);
    if (playing && playingId === id) {
      api.toggle();
      return;
    }
    setPlayingId(id);
    api.playRange(clip.start, clip.end);
  }

  const modeHint =
    lines.length > 0
      ? `Script: ${lines.length} ${lines.length === 1 ? "line" : "lines"}. Analyze places ${Math.max(0, lines.length - 1)} cuts.`
      : "No script: split at every pause longer than the minimum.";

  return (
    <div
      className={dragging ? "shell is-dragging" : "shell"}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <header className="topbar">
        <h1 className="app-title">Audio splitter</h1>
        <label className="prefix-field">
          <span>Clip name prefix</span>
          <input
            value={prefix}
            maxLength={80}
            onChange={(event) => {
              setPrefixTouched(true);
              setPrefix(event.target.value);
            }}
            placeholder="English"
            aria-describedby="prefix-help"
          />
        </label>
        <p id="prefix-help" className="visually-hidden">
          Clips are named like English - 01.mp3.
        </p>
        <div className="top-actions">
          <button type="button" className="button primary" disabled={!audioFile || busy} onClick={() => void analyze()}>
            {phase === "analyzing" ? (
              <LoaderCircle className="spin" aria-hidden="true" size={20} />
            ) : (
              <ScanSearch aria-hidden="true" size={20} />
            )}
            Analyze
          </button>
          <button type="button" className="button" disabled={clips.length === 0 || busy} onClick={() => void downloadAll()}>
            {phase === "exporting" ? (
              <LoaderCircle className="spin" aria-hidden="true" size={20} />
            ) : (
              <Download aria-hidden="true" size={20} />
            )}
            Download all
          </button>
        </div>
      </header>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {!audioFile ? (
        <section className="empty drop-target">
          <FileAudio aria-hidden="true" size={28} />
          <h2>Add an audio file</h2>
          <p>Drop an MP3, WAV, or M4A file here, or browse for one. A script is optional.</p>
          <button type="button" className="button primary" onClick={() => audioInputRef.current?.click()}>
            <FolderOpen aria-hidden="true" size={20} />
            Browse
          </button>
        </section>
      ) : (
        <main>
          <div className="file-line">
            <FileAudio aria-hidden="true" size={20} />
            <p>
              <strong>{audioFile.name}</strong>
              <span className="muted"> {formatBytes(audioFile.size)}</span>
              {audioDuration > 0 && <span className="muted"> · {formatClock(audioDuration)}</span>}
            </p>
            <button type="button" className="button" onClick={() => audioInputRef.current?.click()} disabled={busy}>
              <FolderOpen aria-hidden="true" size={20} />
              Replace audio
            </button>
          </div>

          <div className="settings">
            <label>
              Silence threshold (dB)
              <input value={noiseText} inputMode="decimal" onChange={(event) => setNoiseText(event.target.value)} />
              <small>Sounds quieter than this are treated as pauses. -35 dB is a good start. Move it toward zero, such as -30 dB, if pauses are missed.</small>
            </label>
            <label>
              Minimum pause (seconds)
              <input value={minText} inputMode="decimal" onChange={(event) => setMinText(event.target.value)} />
              <small>Ignore gaps shorter than this. 0.3 seconds skips brief breaths.</small>
            </label>
            <label>
              Padding (seconds)
              <input value={padText} inputMode="decimal" onChange={(event) => setPadText(event.target.value)} />
              <small>Keep this much quiet at each end of a clip so words are not cut off.</small>
            </label>
          </div>

          <section className="script-box">
            <div className="script-heading">
              <label htmlFor="script-text">Script, one clip per line</label>
              <button type="button" className="button" onClick={() => scriptInputRef.current?.click()} disabled={busy}>
                <Upload aria-hidden="true" size={20} />
                Upload .txt
              </button>
            </div>
            <textarea
              id="script-text"
              value={scriptText}
              spellCheck={false}
              onChange={(event) => {
                setScriptText(event.target.value);
                setScriptName("");
              }}
              placeholder="Paste the script, or leave this empty to split on every pause."
            />
            <p className="hint">
              {scriptName ? `${scriptName}. ` : ""}
              {modeHint}
            </p>
            {stale && <p className="hint">Settings or the script changed. Analyze again to update the cuts.</p>}
          </section>

          <section className="stage" aria-label="Waveform">
            <div className="transport">
              <button
                type="button"
                className="button"
                onClick={() => waveRef.current?.toggle()}
                aria-pressed={playing}
              >
                {playing ? <Pause aria-hidden="true" size={20} /> : <Play aria-hidden="true" size={20} />}
                {playing ? "Pause" : "Play"}
              </button>
              <button type="button" className="button" disabled={clips.length === 0 || busy} onClick={splitAtPlayhead}>
                <Scissors aria-hidden="true" size={20} />
                Split at playhead
              </button>
              <p className="time-readout">
                {formatClock(playhead)}
                {durationLimit > 0 ? ` / ${formatClock(durationLimit)}` : ""}
              </p>
              <p className="hint">Space plays and pauses.</p>
            </div>
            <WaveformEditor
              ref={waveRef}
              url={audioUrl}
              clips={clips}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onSlide={onSlide}
              onResize={onResize}
              onTime={setPlayhead}
              onPlaying={(isPlaying) => {
                setPlaying(isPlaying);
                if (!isPlaying) {
                  setPlayingId(null);
                  return;
                }
                const time = waveRef.current?.getTime() ?? 0;
                const clip = clips.find((item) => time >= item.start && time < item.end);
                setPlayingId(clip?.id ?? null);
              }}
              onMediaDuration={setMediaDuration}
            />
          </section>

          {busy && (
            <div className="progress-wrap">
              <p>{progress?.label ?? (phase === "exporting" ? "Preparing clips" : "Analyzing")}</p>
              <div
                className="progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round((progress?.ratio ?? 0.04) * 100)}
                aria-valuetext={progress?.label ?? "Working"}
              >
                <div className="progress-fill" style={{ width: `${Math.max(4, Math.round((progress?.ratio ?? 0.04) * 100))}%` }} />
              </div>
            </div>
          )}

          {clips.length > 0 && (
            <section className="clips" aria-label="Clip list">
              <h2>
                {clips.length} {clips.length === 1 ? "clip" : "clips"}
              </h2>
              <ClipList
                clips={clips}
                selectedId={selectedId}
                playingId={playing ? playingId : null}
                busy={busy}
                onSelect={setSelectedId}
                onPlay={onPlay}
                onRename={onRename}
                onMerge={onMerge}
                onDownload={(id) => void downloadOne(id)}
              />
            </section>
          )}
        </main>
      )}

      <input
        id="audio-file"
        ref={audioInputRef}
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        type="file"
        accept=".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/mp4,audio/x-m4a"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) acceptAudio(file);
        }}
      />
      <input
        id="script-file"
        ref={scriptInputRef}
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        type="file"
        accept=".txt,text/plain"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void acceptScript(file);
        }}
      />
    </div>
  );
}
