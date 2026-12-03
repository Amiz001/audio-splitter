export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;

const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a"]);

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isSupportedAudio(file: { name: string; type: string }): boolean {
  const ext = extensionOf(file.name);
  if (AUDIO_EXTENSIONS.has(ext)) return true;
  return ["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/mp4", "audio/m4a", "audio/x-m4a"].includes(
    file.type,
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function tooLargeMessage(bytes: number): string {
  return `This file is ${formatBytes(bytes)}. The browser can handle files up to 100 MB. Use a shorter file, or run node split.js for a long recording.`;
}

export function sanitizePrefix(prefix: string): string {
  const cleaned = prefix.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim();
  return cleaned || "Clip";
}

export function clipFileName(prefix: string, index: number, count: number): string {
  const width = Math.max(2, String(count).length);
  return `${sanitizePrefix(prefix)} - ${String(index + 1).padStart(width, "0")}.mp3`;
}

export function uniqueFileName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf(".");
  const base = dot >= 0 ? name.slice(0, dot) : name;
  const ext = dot >= 0 ? name.slice(dot) : "";
  let n = 2;
  let next = `${base} (${n})${ext}`;
  while (used.has(next)) {
    n += 1;
    next = `${base} (${n})${ext}`;
  }
  used.add(next);
  return next;
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, "0")}`;
}
