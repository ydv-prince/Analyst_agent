/**
 * Pure utilities for parsing backend dataset profiling summaries (`session.datasetSummary`),
 * formatting technical metadata, and exporting tabular results cleanly on the client.
 */

const COLUMN_LINE_RE = /^-\s+(.+?)\s+\((number|string|boolean|date),\s*nulls=(\d+)\)(?:\s+\[min=([^,\]]+),\s*max=([^,\]]+),\s*mean=([^\]]+)\])?$/i;

/**
 * Parses `session.datasetSummary` and `session.datasetMeta` produced by `server/src/services/datasetProfiler.js`
 * into structured schema columns and sample rows for the Dataset Inspector UI.
 */
export function parseDatasetProfile(datasetSummary, datasetMeta = null) {
  if (!datasetSummary && !datasetMeta) {
    return null;
  }

  const rowCount = Number.isFinite(datasetMeta?.rowCount) ? datasetMeta.rowCount : 0;
  const columnCount = Number.isFinite(datasetMeta?.columnCount) ? datasetMeta.columnCount : 0;
  const columns = [];
  const sampleRows = [];
  let truncated = false;

  if (typeof datasetSummary === 'string' && datasetSummary.trim()) {
    const lines = datasetSummary.split(/\r?\n/);
    let section = 'header';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (line.includes('...[summary truncated]')) {
        truncated = true;
        continue;
      }

      if (line === 'Columns:') {
        section = 'columns';
        continue;
      }

      if (line.startsWith('Sample rows')) {
        section = 'samples';
        continue;
      }

      if (section === 'columns' && line.startsWith('- ')) {
        const match = line.match(COLUMN_LINE_RE);
        if (match) {
          const [, name, rawType, rawNulls, rawMin, rawMax, rawMean] = match;
          const nullCount = Number(rawNulls) || 0;
          const completenessPct = rowCount > 0
            ? Math.max(0, Math.min(100, ((rowCount - nullCount) / rowCount) * 100))
            : 100;

          const col = {
            name: name.trim(),
            type: rawType.toLowerCase(),
            nullCount,
            completenessPct
          };

          if (rawMin !== undefined && rawMax !== undefined && rawMean !== undefined) {
            const min = Number(rawMin);
            const max = Number(rawMax);
            const mean = Number(rawMean);
            if (Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(mean)) {
              col.min = min;
              col.max = max;
              col.mean = mean;
            }
          }
          columns.push(col);
        } else {
          // Fallback if column name had unusual formatting
          columns.push({
            name: line.slice(2).trim(),
            type: 'string',
            nullCount: 0,
            completenessPct: 100
          });
        }
      } else if (section === 'samples' && line.startsWith('{') && line.endsWith('}')) {
        try {
          const parsedRow = JSON.parse(line);
          if (parsedRow && typeof parsedRow === 'object' && !Array.isArray(parsedRow)) {
            sampleRows.push(parsedRow);
          }
        } catch {
          // Ignore truncated sample JSON line at summary cap boundary
        }
      }
    }
  }

  // Derive sample headers from columns or sample row keys
  const sampleHeaders = columns.length > 0
    ? columns.map((c) => c.name)
    : Array.from(
        sampleRows.reduce((acc, row) => {
          Object.keys(row).forEach((k) => acc.add(k));
          return acc;
        }, new Set())
      );

  return {
    originalName: datasetMeta?.originalName || 'dataset',
    format: (datasetMeta?.format || 'csv').toUpperCase(),
    sizeBytes: datasetMeta?.sizeBytes || 0,
    uploadedAt: datasetMeta?.uploadedAt || null,
    rowCount,
    columnCount: columnCount || columns.length,
    columns,
    sampleHeaders,
    sampleRows,
    truncated
  };
}

/**
 * Formats byte counts into readable technical units (B, KB, MB).
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Formats ISO dates into compact operational timestamps.
 */
export function formatTimestamp(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';

  const now = Date.now();
  const diffMs = now - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);

  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined
  });
}

/**
 * Serializes 2D table rows into RFC-4180 CSV text for client-side export.
 */
export function serializeTableToCsv(headers, rows) {
  const escapeCell = (val) => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [];
  if (Array.isArray(headers) && headers.length > 0) {
    lines.push(headers.map(escapeCell).join(','));
  }
  if (Array.isArray(rows)) {
    for (const row of rows) {
      lines.push(row.map(escapeCell).join(','));
    }
  }
  return lines.join('\r\n');
}

/**
 * Triggers a browser file download from string content.
 */
export function triggerTextDownload(filename, content, mimeType = 'text/csv;charset=utf-8') {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
