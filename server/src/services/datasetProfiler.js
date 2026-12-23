export const MAX_DATASET_SUMMARY_CHARS = 4000;
export const MAX_PROFILE_COLUMNS = 500;
export const MAX_PROFILE_ROWS = 50000;
export const MAX_PROFILE_CELLS = 1000000;
const MAX_SAMPLE_ROWS = 5;
const MAX_CELL_PREVIEW_CHARS = 80;
const MAX_COLUMN_NAME_CHARS = 120;

function createProfilerError(message) {
  const err = new Error(message);
  err.status = 400;
  err.code = 'INVALID_DATASET_CONTENT';
  return err;
}

/**
 * Strips control characters, line breaks, and prompt boundary tags so untrusted
 * filenames, headers, or cell values cannot escape <dataset_summary> framing.
 */
function sanitizeSummaryText(raw, maxChars = MAX_CELL_PREVIEW_CHARS) {
  const singleLine = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/<\/?\s*dataset_summary\s*>/gi, '[redacted_tag]')
    .trim();
  if (maxChars > 0 && singleLine.length > maxChars) {
    return `${singleLine.slice(0, Math.max(0, maxChars - 3))}...`;
  }
  return singleLine;
}

/**
 * RFC-4180 quote-aware delimiter-separated parser (handles \r\n, \n, escaped "" quotes).
 * Enforces hard column, row, and cell ceilings to prevent event-loop freeze or heap OOM.
 */
function parseDelimitedRecords(text, delimiter) {
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  const normalized = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const pushRow = (row) => {
    if (rows.length === 0 && row.length > MAX_PROFILE_COLUMNS) {
      throw createProfilerError(
        `Dataset exceeds maximum supported column count (${MAX_PROFILE_COLUMNS}).`
      );
    }
    if (rows.length > MAX_PROFILE_ROWS) {
      throw createProfilerError(
        `Dataset exceeds maximum supported row count for profiling (${MAX_PROFILE_ROWS}).`
      );
    }
    rows.push(row);
  };

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
      if (currentRow.length > MAX_PROFILE_COLUMNS) {
        throw createProfilerError(
          `Dataset exceeds maximum supported column count (${MAX_PROFILE_COLUMNS}).`
        );
      }
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField);
      pushRow(currentRow);
      currentRow = [];
      currentField = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField);
      pushRow(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw createProfilerError('Malformed delimited dataset: unterminated quoted field.');
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    pushRow(currentRow);
  }

  const nonEmptyRows = rows.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmptyRows.length < 2) {
    throw createProfilerError('Delimited dataset must contain a header row and at least one data row.');
  }

  const headers = nonEmptyRows[0].map((h, idx) => {
    const cleaned = sanitizeSummaryText(h, MAX_COLUMN_NAME_CHARS);
    return cleaned || `column_${idx + 1}`;
  });

  if (headers.length === 0) {
    throw createProfilerError('Dataset contains zero columns.');
  }

  const dataRowCount = nonEmptyRows.length - 1;
  if (dataRowCount > MAX_PROFILE_ROWS) {
    throw createProfilerError(
      `Dataset exceeds maximum supported row count for profiling (${MAX_PROFILE_ROWS}).`
    );
  }
  if (dataRowCount * headers.length > MAX_PROFILE_CELLS) {
    throw createProfilerError(
      `Dataset exceeds maximum supported cell volume for profiling (${MAX_PROFILE_CELLS} cells).`
    );
  }

  const records = [];
  for (let r = 1; r < nonEmptyRows.length; r++) {
    const row = nonEmptyRows[r];
    const obj = Object.create(null);
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = row[c] !== undefined ? row[c].trim() : '';
    }
    records.push(obj);
  }

  return { headers, records };
}

function normalizeJsonRecords(parsed) {
  let items;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.data)) {
    items = parsed.data;
  } else if (parsed && typeof parsed === 'object') {
    items = [parsed];
  } else {
    throw createProfilerError('JSON dataset must be an object, an array of objects, or { data: [...] }.');
  }

  const objectItems = items.filter((item) => item && typeof item === 'object' && !Array.isArray(item));
  if (objectItems.length === 0) {
    throw createProfilerError('JSON dataset must contain at least one record object.');
  }

  if (objectItems.length > MAX_PROFILE_ROWS) {
    throw createProfilerError(
      `Dataset exceeds maximum supported row count for profiling (${MAX_PROFILE_ROWS}).`
    );
  }

  const headerSet = new Set();
  const normalizedRecords = [];

  for (const row of objectItems) {
    const safeRow = Object.create(null);
    for (const key of Object.keys(row)) {
      const cleanedKey = sanitizeSummaryText(key, MAX_COLUMN_NAME_CHARS);
      if (!cleanedKey) continue;
      if (!headerSet.has(cleanedKey)) {
        headerSet.add(cleanedKey);
        if (headerSet.size > MAX_PROFILE_COLUMNS) {
          throw createProfilerError(
            `Dataset exceeds maximum supported column count (${MAX_PROFILE_COLUMNS}).`
          );
        }
      }
      safeRow[cleanedKey] = row[key];
    }
    normalizedRecords.push(safeRow);
  }

  const headers = Array.from(headerSet);
  if (headers.length === 0) {
    throw createProfilerError('JSON dataset contains zero columns.');
  }

  if (normalizedRecords.length * headers.length > MAX_PROFILE_CELLS) {
    throw createProfilerError(
      `Dataset exceeds maximum supported cell volume for profiling (${MAX_PROFILE_CELLS} cells).`
    );
  }

  return { headers, records: normalizedRecords };
}

function parseNdjsonRecords(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    throw createProfilerError('NDJSON dataset contains no records.');
  }

  if (lines.length > MAX_PROFILE_ROWS) {
    throw createProfilerError(
      `Dataset exceeds maximum supported row count for profiling (${MAX_PROFILE_ROWS}).`
    );
  }

  const parsedLines = lines.map((line, idx) => {
    try {
      return JSON.parse(line);
    } catch {
      throw createProfilerError(`Invalid JSON on NDJSON line ${idx + 1}.`);
    }
  });

  return normalizeJsonRecords(parsedLines);
}

function isNullishValue(val) {
  if (val === undefined || val === null) return true;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    return lower === '' || lower === 'null' || lower === 'na' || lower === 'nan' || lower === 'none';
  }
  return false;
}

function classifyAndStats(headers, records) {
  return headers.map((name) => {
    let nullCount = 0;
    let numericCount = 0;
    let booleanCount = 0;
    let dateCount = 0;
    let nonNullCount = 0;
    let numMin = Infinity;
    let numMax = -Infinity;
    let numSum = 0;

    for (const row of records) {
      const raw = Object.prototype.hasOwnProperty.call(row, name) ? row[name] : undefined;
      if (isNullishValue(raw)) {
        nullCount++;
        continue;
      }
      nonNullCount++;

      if (typeof raw === 'number' && Number.isFinite(raw)) {
        numericCount++;
        if (raw < numMin) numMin = raw;
        if (raw > numMax) numMax = raw;
        numSum += raw;
      } else if (typeof raw === 'boolean') {
        booleanCount++;
      } else if (typeof raw === 'string') {
        const trimmed = raw.trim();
        const lower = trimmed.toLowerCase();
        if (lower === 'true' || lower === 'false') {
          booleanCount++;
        } else if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
          const num = Number(trimmed);
          if (Number.isFinite(num)) {
            numericCount++;
            if (num < numMin) numMin = num;
            if (num > numMax) numMax = num;
            numSum += num;
          }
        } else if (/^\d{4}-\d{2}-\d{2}/.test(trimmed) && !Number.isNaN(Date.parse(trimmed))) {
          dateCount++;
        }
      }
    }

    let type = 'string';
    if (nonNullCount > 0) {
      if (numericCount === nonNullCount) type = 'number';
      else if (booleanCount === nonNullCount) type = 'boolean';
      else if (dateCount === nonNullCount) type = 'date';
    }

    const col = { name, type, nullCount };
    if (type === 'number' && numericCount > 0) {
      col.min = Number(numMin.toFixed(4));
      col.max = Number(numMax.toFixed(4));
      col.mean = Number((numSum / numericCount).toFixed(4));
    }
    return col;
  });
}

function formatCellPreview(val) {
  if (val === undefined || val === null) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return sanitizeSummaryText(str, MAX_CELL_PREVIEW_CHARS);
}

/**
 * Profiles a CSV, TSV, JSON, or NDJSON dataset buffer and produces a bounded summary string.
 */
export function profileDataset({
  buffer,
  ext,
  originalName = 'dataset',
  maxSummaryChars = MAX_DATASET_SUMMARY_CHARS
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createProfilerError('Dataset buffer cannot be empty.');
  }

  const normalizedExt = String(ext || '').toLowerCase();
  const rawText = buffer.toString('utf8');
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;

  let parsed;
  if (normalizedExt === '.csv') {
    parsed = parseDelimitedRecords(text, ',');
  } else if (normalizedExt === '.tsv') {
    parsed = parseDelimitedRecords(text, '\t');
  } else if (normalizedExt === '.json') {
    let jsonObj;
    try {
      jsonObj = JSON.parse(text);
    } catch {
      throw createProfilerError('Invalid JSON syntax in uploaded dataset.');
    }
    parsed = normalizeJsonRecords(jsonObj);
  } else if (normalizedExt === '.ndjson') {
    parsed = parseNdjsonRecords(text);
  } else {
    throw createProfilerError(`Unsupported dataset extension '${normalizedExt}'.`);
  }

  const { headers, records } = parsed;
  const columns = classifyAndStats(headers, records);
  const rowCount = records.length;
  const columnCount = headers.length;
  const format = normalizedExt.replace(/^\./, '');
  const safeOriginalName = sanitizeSummaryText(originalName, MAX_COLUMN_NAME_CHARS) || 'dataset';

  const columnLines = columns.map((c) => {
    const parts = [`- ${c.name} (${c.type}, nulls=${c.nullCount})`];
    if (c.type === 'number') {
      parts.push(`[min=${c.min}, max=${c.max}, mean=${c.mean}]`);
    }
    return parts.join(' ');
  });

  const sampleRows = records.slice(0, MAX_SAMPLE_ROWS).map((row) => {
    const previewObj = Object.create(null);
    for (const h of headers) {
      const val = Object.prototype.hasOwnProperty.call(row, h) ? row[h] : undefined;
      previewObj[h] = formatCellPreview(val);
    }
    return JSON.stringify(previewObj);
  });

  const sections = [
    `File: ${safeOriginalName} (${format.toUpperCase()})`,
    `Shape: ${rowCount} rows x ${columnCount} columns`,
    `Columns:`,
    ...columnLines,
    `Sample rows (first ${sampleRows.length}):`,
    ...sampleRows
  ];

  let summary = sections.join('\n');
  if (summary.length > maxSummaryChars) {
    const suffix = '\n...[summary truncated]';
    const sliceLen = Math.max(0, maxSummaryChars - suffix.length);
    summary = `${summary.slice(0, sliceLen)}${suffix}`.slice(0, maxSummaryChars);
  }

  return {
    summary,
    rowCount,
    columnCount,
    columns,
    format
  };
}

export default {
  MAX_DATASET_SUMMARY_CHARS,
  MAX_PROFILE_COLUMNS,
  MAX_PROFILE_ROWS,
  MAX_PROFILE_CELLS,
  profileDataset
};
