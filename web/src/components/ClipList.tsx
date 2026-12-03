import { Download, Merge, Pause, Play, TriangleAlert } from "lucide-react";
import { formatClock } from "../lib/names";
import type { RangeClip } from "../lib/edit";

type Props = {
  clips: RangeClip[];
  selectedId: string | null;
  playingId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onPlay: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onMerge: (id: string) => void;
  onDownload: (id: string) => void;
};

export function ClipList({
  clips,
  selectedId,
  playingId,
  busy,
  onSelect,
  onPlay,
  onRename,
  onMerge,
  onDownload,
}: Props) {
  return (
    <div className="clip-table" role="table" aria-label="Clips">
      <div className="clip-head" role="row">
        <span role="columnheader">#</span>
        <span role="columnheader">Name</span>
        <span role="columnheader">Length</span>
        <span role="columnheader">Script</span>
        <span role="columnheader">Warning</span>
        <span role="columnheader">Actions</span>
      </div>
      <div className="clip-body" role="rowgroup">
        {clips.map((clip, index) => {
          const selected = clip.id === selectedId;
          const playing = clip.id === playingId;
          return (
            <div
              key={clip.id}
              className={selected ? "clip-row is-selected" : "clip-row"}
              role="row"
              aria-selected={selected}
              onClick={() => onSelect(clip.id)}
            >
              <span className="clip-index" role="cell">
                {String(index + 1).padStart(2, "0")}
              </span>
              <span role="cell">
                <input
                  aria-label={`Name for clip ${index + 1}`}
                  value={clip.name.replace(/\.mp3$/i, "")}
                  onChange={(event) => onRename(clip.id, event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                />
              </span>
              <span className="clip-time" role="cell">
                {formatClock(clip.end - clip.start)}
              </span>
              <span className="clip-script" role="cell">
                {clip.text || <span className="muted">No script line</span>}
              </span>
              <span className="clip-warning" role="cell">
                {clip.warning ? (
                  <>
                    <TriangleAlert aria-hidden="true" size={20} />
                    <span>{clip.warning}</span>
                  </>
                ) : (
                  <span className="muted">None</span>
                )}
              </span>
              <span className="clip-actions" role="cell">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={playing ? `Pause clip ${index + 1}` : `Play clip ${index + 1}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onPlay(clip.id);
                  }}
                >
                  {playing ? <Pause aria-hidden="true" size={20} /> : <Play aria-hidden="true" size={20} />}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Merge clip ${index + 1} with the next clip`}
                  disabled={busy || index === clips.length - 1}
                  onClick={(event) => {
                    event.stopPropagation();
                    onMerge(clip.id);
                  }}
                >
                  <Merge aria-hidden="true" size={20} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Download clip ${index + 1}`}
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    onDownload(clip.id);
                  }}
                >
                  <Download aria-hidden="true" size={20} />
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
