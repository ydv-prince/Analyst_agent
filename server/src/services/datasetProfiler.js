export const MAX_DATASET_SUMMARY_CHARS = 4000;
const MAX_SAMPLE_ROWS = 5;
const MAX_CELL_PREVIEW_CHARS = 80;

function createProfilerError(message) {
  const err = new Error(message);
  err.status = 400;
  err.code = 'INVALID_DATASET_CONTENT';
  return err;
}

/**
 * RFC-4180 quote-aware delimiter-separated parser (handles \r\n, \n, escaped "" quotes).
 */
function parseDelimitedRecords(text, delimiter) {
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  const normalized = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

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
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField);
      rows.push(currentRow);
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
    rows.push(currentRow);
  }

  const nonEmptyRows = rows.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmptyRows.length < 2) {
    throw createProfilerError('Delimited dataset must contain a header row and at least one data row.');
  }

  const headers = nonEmptyRows[0].map((h, idx) => {
    const trimmed = String(h || '').trim();
    return trimmed || `column_${idx + 1}`;
  });

  if (headers.length === 0) {
    throw createProfilerError('Dataset contains zero columns.');
  }

  const records = [];
  for (let r = 1; r < nonEmptyRows.length; r++) {
    const row = nonEmptyRows[r];
    const obj = {};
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

  const headerSet = new Set();
  for (const row of objectItems) {
    for (const key of Object.keys(row)) {
      if (key.trim()) headerSet.add(key);
    }
  }
  const headers = Array.from(headerSet);
  if (headers.length === 0) {
    throw createProfilerError('JSON dataset contains zero columns.');
  }

  return { headers, records: objectItems };
}

function parseNdjsonRecords(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    throw createProfilerError('NDJSON dataset contains no records.');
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
      const raw = row[name];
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
  const singleLine = str.replace(/[\r\n]+/g, ' ').trim();
  return singleLine.length > MAX_CELL_PREVIEW_CHARS
    ? `${singleLine.slice(0, MAX_CELL_PREVIEW_CHARS - 3)}...`
    : singleLine;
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
  const text = buffer.toString('utf8');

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

  const columnLines = columns.map((c) => {
    const parts = [`- ${c.name} (${c.type}, nulls=${c.nullCount})`];
    if (c.type === 'number') {
      parts.push(`[min=${c.min}, max=${c.max}, mean=${c.mean}]`);
    }
    return parts.join(' ');
  });

  const sampleRows = records.slice(0, MAX_SAMPLE_ROWS).map((row) => {
    const previewObj = {};
    for (const h of headers) {
      previewObj[h] = formatCellPreview(row[h]);
    }
    return JSON.stringify(previewObj);
  });

  const sections = [
    `File: ${originalName} (${format.toUpperCase()})`,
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
  profileDataset
};
