function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function format3(value: number): string {
  return (Math.round(value * 1000) / 1000).toFixed(3);
}

export function buildReportCsv(
  clips: { name: string; start: number; end: number; text: string; warning: string }[],
): string {
  const header = ["clip_number", "filename", "start", "end", "duration", "script_text", "warning"];
  const rows = [header.join(",")];
  clips.forEach((clip, index) => {
    rows.push(
      [
        String(index + 1),
        csvField(clip.name),
        format3(clip.start),
        format3(clip.end),
        format3(clip.end - clip.start),
        csvField(clip.text),
        csvField(clip.warning),
      ].join(","),
    );
  });
  return `\uFEFF${rows.join("\n")}\n`;
}
