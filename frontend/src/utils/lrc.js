const TIMESTAMP_PATTERN = /\[(\d+):([0-5]?\d)(?:[.,](\d{1,3}))?\]/g;

function parseTimestamp(minutes, seconds, fraction = '') {
  return Number(minutes) * 60
    + Number(seconds)
    + Number(fraction.padEnd(3, '0')) / 1000;
}

export function parseLrc(content) {
  const lines = [];
  const metadata = {};
  let offset = 0;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const timestamps = [...line.matchAll(TIMESTAMP_PATTERN)];
    if (timestamps.length) {
      const text = line.replace(TIMESTAMP_PATTERN, '').trim();
      for (const [, minutes, seconds, fraction = ''] of timestamps) {
        lines.push({
          time: Math.max(0, parseTimestamp(minutes, seconds, fraction) + offset),
          text,
        });
      }
      continue;
    }

    const tag = line.match(/^\[([a-z]+):(.*)\]$/i);
    if (tag) {
      const key = tag[1].toLowerCase();
      metadata[key] = tag[2].trim();
      if (key === 'offset' && Number.isFinite(Number(tag[2]))) {
        offset = Number(tag[2]) / 1000;
      }
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return { metadata, lines };
}
