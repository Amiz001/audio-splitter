import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import WaveSurfer from "wavesurfer.js";
import RegionsPlugin from "wavesurfer.js/dist/plugins/regions.esm.js";

export type WaveformApi = {
  toggle: () => void;
  playRange: (start: number, end: number) => void;
  getTime: () => number;
  isPlaying: () => boolean;
};

type ClipSpan = { id: string; start: number; end: number };

type Props = {
  url: string | null;
  clips: ClipSpan[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onSlide: (index: number, time: number) => void;
  onResize: (id: string, start: number, end: number) => void;
  onTime: (time: number) => void;
  onPlaying: (playing: boolean) => void;
  onMediaDuration: (duration: number) => void;
};

export const WaveformEditor = forwardRef<WaveformApi, Props>(function WaveformEditor(
  { url, clips, selectedId, onSelect, onSlide, onResize, onTime, onPlaying, onMediaDuration },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const waveRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<RegionsPlugin | null>(null);
  const [duration, setDuration] = useState(0);
  const clipsRef = useRef(clips);
  const handlers = useRef({ onSelect, onResize, onTime, onPlaying, onMediaDuration, onSlide });
  clipsRef.current = clips;
  handlers.current = { onSelect, onResize, onTime, onPlaying, onMediaDuration, onSlide };

  useImperativeHandle(ref, () => ({
    toggle() {
      waveRef.current?.playPause();
    },
    playRange(start: number, end: number) {
      void waveRef.current?.play(start, end);
    },
    getTime() {
      return waveRef.current?.getCurrentTime() ?? 0;
    },
    isPlaying() {
      return waveRef.current?.isPlaying() ?? false;
    },
  }));

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !url) return;
    setDuration(0);
    const regions = RegionsPlugin.create();
    const wave = WaveSurfer.create({
      container,
      url,
      height: 160,
      waveColor: "#5c574e",
      progressColor: "#e8a317",
      cursorColor: "#f3f0e8",
      cursorWidth: 2,
      normalize: true,
      dragToSeek: true,
      hideScrollbar: true,
      autoScroll: false,
      plugins: [regions],
    });
    waveRef.current = wave;
    regionsRef.current = regions;

    const mark = () => handlers.current.onTime(wave.getCurrentTime());
    wave.on("ready", () => {
      const next = wave.getDuration();
      setDuration(next);
      handlers.current.onMediaDuration(next);
    });
    wave.on("timeupdate", mark);
    wave.on("seeking", mark);
    wave.on("play", () => handlers.current.onPlaying(true));
    wave.on("pause", () => handlers.current.onPlaying(false));
    wave.on("finish", () => handlers.current.onPlaying(false));
    regions.on("region-clicked", (region, event) => {
      event.stopPropagation();
      handlers.current.onSelect(String(region.id));
    });
    regions.on("region-updated", (region) => {
      handlers.current.onResize(String(region.id), region.start, region.end);
    });

    return () => {
      wave.destroy();
      waveRef.current = null;
      regionsRef.current = null;
    };
  }, [url]);

  useEffect(() => {
    const regions = regionsRef.current;
    const wave = waveRef.current;
    if (!regions || !wave) return;
    regions.clearRegions();
    for (const clip of clips) {
      if (!(clip.end > clip.start)) continue;
      regions.addRegion({
        id: clip.id,
        start: clip.start,
        end: clip.end,
        drag: false,
        resize: true,
        color: clip.id === selectedId ? "rgba(232, 163, 23, 0.34)" : "rgba(232, 163, 23, 0.14)",
        minLength: 0.1,
      });
    }
  }, [clips, selectedId, url]);

  function beginSlide(index: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    const bounds = containerRef.current?.getBoundingClientRect();
    const wave = waveRef.current;
    if (!bounds || !wave) return;
    const duration = wave.getDuration();
    if (!(duration > 0)) return;
    const move = (pointer: globalThis.PointerEvent) => {
      const ratio = (pointer.clientX - bounds.left) / bounds.width;
      const time = Math.min(duration, Math.max(0, ratio * duration));
      handlers.current.onSlide(index, time);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  }

  function nudge(index: number, event: ReactKeyboardEvent<HTMLButtonElement>) {
    const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!direction) return;
    event.preventDefault();
    const duration = waveRef.current?.getDuration() ?? 0;
    const left = clipsRef.current[index];
    const right = clipsRef.current[index + 1];
    if (!left || !right || !(duration > 0)) return;
    const step = event.shiftKey ? 0.5 : 0.05;
    const marker = (left.end + right.start) / 2 + direction * step;
    handlers.current.onSlide(index, Math.min(duration, Math.max(0, marker)));
  }

  return (
    <div className="wave-frame">
      <div ref={containerRef} className="wave-surface" />
      {url && duration > 0 && (
        <div className="cut-layer">
          {clips.slice(0, -1).map((clip, index) => {
            const next = clips[index + 1];
            const marker = (clip.end + next.start) / 2;
            const left = `${(marker / duration) * 100}%`;
            return (
              <button
                key={`${clip.id}-cut`}
                type="button"
                className="cut-handle"
                style={{ left }}
                role="slider"
                aria-label={`Cut between clip ${index + 1} and ${index + 2}`}
                aria-valuemin={0}
                aria-valuemax={Math.round(duration * 10) / 10}
                aria-valuenow={Math.round(marker * 10) / 10}
                aria-valuetext={`${marker.toFixed(2)} seconds`}
                data-cut-handle="true"
                onPointerDown={(event) => beginSlide(index, event)}
                onKeyDown={(event) => nudge(index, event)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
});
