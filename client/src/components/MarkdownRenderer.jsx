import React, { useState } from 'react';
import { serializeTableToCsv, triggerTextDownload } from '../utils/datasetParser.js';
import { CopyIcon, CheckIcon, DownloadIcon, PlayIcon } from './Icons.jsx';

const NUMERIC_CELL_RE = /^[+-]?[$€£¥]?\d{1,3}(?:,\d{3})*(?:\.\d+)?%?$|^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?%?$/i;

function isNumericCell(text) {
  if (typeof text !== 'string') return false;
  const cleaned = text.replace(/\*\*/g, '').trim();
  return cleaned.length > 0 && NUMERIC_CELL_RE.test(cleaned);
}

function CodeBlock({ language, codeText, onRunPython }) {
  const [copied, setCopied] = useState(false);
  const normalizedLang = (language || '').toLowerCase();
  const isPython =
    normalizedLang === 'python' ||
    normalizedLang === 'python-exec' ||
    normalizedLang === 'py';

  const handleCopy = async () => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(codeText);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }
    } catch {
      // Clipboard API unavailable in non-secure context
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-white/[0.09] bg-canvas font-mono text-xs">
      <div className="flex items-center justify-between border-b border-white/[0.07] bg-panel px-3 py-1.5">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-medium text-ink-secondary">
            {language || 'code'}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {isPython && typeof onRunPython === 'function' && (
            <button
              type="button"
              onClick={() => onRunPython(codeText)}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-sans text-[11px] font-medium text-emerald-400 transition-colors hover:bg-emerald-500/10"
              title="Open and run in Python Sandbox"
            >
              <PlayIcon className="h-3 w-3" />
              <span>Sandbox</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-sans text-[11px] font-medium text-ink-secondary transition-colors hover:bg-white/[0.06] hover:text-ink-primary"
            aria-label="Copy code to clipboard"
          >
            {copied ? (
              <>
                <CheckIcon className="h-3 w-3 text-emerald-400" />
                <span className="text-emerald-400">Copied</span>
              </>
            ) : (
              <>
                <CopyIcon className="h-3 w-3" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>
      <pre className="overflow-x-auto p-3.5 text-xs leading-relaxed text-slate-200 whitespace-pre font-mono">
        <code>{codeText}</code>
      </pre>
    </div>
  );
}

function AnalyticalTable({ headerRow, bodyRows, tableIndex }) {
  const numericCols = headerRow.map((_, colIdx) => {
    if (bodyRows.length === 0) return false;
    let numericHits = 0;
    let nonEmpty = 0;
    for (const row of bodyRows) {
      const val = (row[colIdx] || '').trim();
      if (!val || val === '—' || val === '-' || val.toLowerCase() === 'null') continue;
      nonEmpty++;
      if (isNumericCell(val)) numericHits++;
    }
    return nonEmpty > 0 && numericHits / nonEmpty >= 0.7;
  });

  const handleExportCsv = () => {
    const cleanCell = (c) => String(c || '').replace(/`/g, '').replace(/\*\*/g, '');
    const csv = serializeTableToCsv(
      headerRow.map(cleanCell),
      bodyRows.map((r) => r.map(cleanCell))
    );
    triggerTextDownload(`analysis-table-${tableIndex + 1}.csv`, csv);
  };

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-white/[0.09] bg-canvas">
      <div className="flex items-center justify-between border-b border-white/[0.07] bg-panel px-3 py-1.5">
        <span className="tabular-nums font-mono text-[11px] text-ink-muted">
          {bodyRows.length} {bodyRows.length === 1 ? 'row' : 'rows'} × {headerRow.length} cols
        </span>
        <button
          type="button"
          onClick={handleExportCsv}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-white/[0.06] hover:text-ink-primary"
          title="Export table as CSV"
        >
          <DownloadIcon className="h-3 w-3" />
          <span>Export CSV</span>
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-white/[0.08] bg-panel/70">
              {headerRow.map((cell, cIdx) => (
                <th
                  key={cIdx}
                  className={`px-3 py-2 font-semibold text-ink-primary border-r border-white/[0.05] last:border-r-0 ${
                    numericCols[cIdx] ? 'text-right' : 'text-left'
                  }`}
                >
                  {parseInline(cell)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.map((row, rIdx) => (
              <tr
                key={rIdx}
                className="border-b border-white/[0.05] last:border-b-0 transition-colors hover:bg-white/[0.025]"
              >
                {headerRow.map((_, cIdx) => {
                  const cell = row[cIdx] ?? '';
                  const isNum = numericCols[cIdx];
                  return (
                    <td
                      key={cIdx}
                      className={`px-3 py-2 text-ink-primary/90 border-r border-white/[0.04] last:border-r-0 ${
                        isNum ? 'tabular-nums font-mono text-right' : 'text-left'
                      }`}
                    >
                      {parseInline(cell)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Zero-dependency Markdown renderer for analytical responses, tables, and code blocks.
 * Never injects raw HTML (safe from XSS).
 */
export function MarkdownRenderer({ content, isUser = false, onRunPython = null }) {
  if (!content) return null;

  const lines = String(content).split('\n');
  const elements = [];
  let index = 0;
  let tableCounter = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // 1. Fenced Code Block: ```lang ... ```
    if (trimmed.startsWith('```')) {
      const language = trimmed.slice(3).trim();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      elements.push(
        <CodeBlock
          key={`code-${index++}`}
          language={language}
          codeText={codeLines.join('\n')}
          onRunPython={onRunPython}
        />
      );
      continue;
    }

    // 2. Markdown Table: lines starting and ending with |
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const tableLines = [line];
      while (
        i + 1 < lines.length &&
        lines[i + 1].trim().startsWith('|') &&
        lines[i + 1].trim().endsWith('|')
      ) {
        i++;
        tableLines.push(lines[i]);
      }

      const rows = tableLines.map((l) =>
        l
          .trim()
          .split('|')
          .slice(1, -1)
          .map((c) => c.trim())
      );

      const headerRow = rows[0] || [];
      const hasDelimiter = rows.length > 1 && rows[1].every((c) => /^:?-+:?$/.test(c));
      const bodyRows = hasDelimiter ? rows.slice(2) : rows.slice(1);

      elements.push(
        <AnalyticalTable
          key={`table-${index++}`}
          headerRow={headerRow}
          bodyRows={bodyRows}
          tableIndex={tableCounter++}
        />
      );
      continue;
    }

    // 3. Horizontal Rule
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      elements.push(<hr key={`hr-${index++}`} className="my-3 border-white/[0.08]" />);
      continue;
    }

    // 4. Headings: #, ##, ###, ####
    if (line.startsWith('# ')) {
      elements.push(
        <h1
          key={`h1-${index++}`}
          className="mt-4 mb-1.5 text-lg font-semibold tracking-tight text-ink-primary first:mt-0"
        >
          {parseInline(line.slice(2))}
        </h1>
      );
      continue;
    }
    if (line.startsWith('## ')) {
      elements.push(
        <h2
          key={`h2-${index++}`}
          className="mt-3.5 mb-1.5 text-base font-semibold tracking-tight text-ink-primary first:mt-0"
        >
          {parseInline(line.slice(3))}
        </h2>
      );
      continue;
    }
    if (line.startsWith('### ')) {
      elements.push(
        <h3
          key={`h3-${index++}`}
          className="mt-3 mb-1 text-sm font-semibold text-ink-primary first:mt-0"
        >
          {parseInline(line.slice(4))}
        </h3>
      );
      continue;
    }
    if (line.startsWith('#### ')) {
      elements.push(
        <h4
          key={`h4-${index++}`}
          className="mt-2.5 mb-1 text-xs font-semibold uppercase tracking-wider text-ink-secondary"
        >
          {parseInline(line.slice(5))}
        </h4>
      );
      continue;
    }

    // 5. Blockquotes
    if (trimmed.startsWith('> ')) {
      elements.push(
        <blockquote
          key={`bq-${index++}`}
          className="my-2 border-l-2 border-accent/60 bg-white/[0.02] py-1.5 pl-3 pr-2 text-xs leading-relaxed text-ink-secondary"
        >
          {parseInline(trimmed.slice(2))}
        </blockquote>
      );
      continue;
    }

    // 6. Ordered list items
    const orderedMatch = trimmed.match(/^(\d+)\.\s+(.+)$/);
    if (orderedMatch) {
      elements.push(
        <div
          key={`oli-${index++}`}
          className="my-1 flex items-start gap-2 text-[13.5px] leading-relaxed text-ink-primary/90"
        >
          <span className="tabular-nums font-mono text-xs font-medium text-ink-muted mt-0.5 min-w-[1.25rem]">
            {orderedMatch[1]}.
          </span>
          <span className="flex-1">{parseInline(orderedMatch[2])}</span>
        </div>
      );
      continue;
    }

    // 7. Unordered bullet lists
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      elements.push(
        <div
          key={`li-${index++}`}
          className="my-1 flex items-start gap-2.5 text-[13.5px] leading-relaxed text-ink-primary/90"
        >
          <span className="mt-2 h-1 w-1 flex-shrink-0 rounded-full bg-accent" />
          <span className="flex-1">{parseInline(trimmed.slice(2))}</span>
        </div>
      );
      continue;
    }

    // 8. Empty lines
    if (!trimmed) {
      elements.push(<div key={`sp-${index++}`} className="h-1.5" />);
      continue;
    }

    // 9. Regular prose paragraph
    elements.push(
      <p
        key={`p-${index++}`}
        className={`my-1 text-[13.5px] leading-relaxed ${
          isUser ? 'text-ink-primary' : 'text-ink-primary/90'
        }`}
      >
        {parseInline(line)}
      </p>
    );
  }

  return <div className="space-y-0.5">{elements}</div>;
}

/**
 * Parses inline markdown: bold (**text**), italics (*text*), and inline code (`code`).
 */
function parseInline(text) {
  if (!text) return '';

  const codeParts = text.split(/(`[^`]+`)/g);

  return codeParts.map((part, pIdx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={`code-${pIdx}`}
          className="mx-0.5 rounded border border-white/[0.08] bg-canvas px-1.5 py-0.5 font-mono text-[12px] text-sky-300"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    const boldParts = part.split(/(\*\*[^*]+\*\*)/g);
    return (
      <React.Fragment key={`span-${pIdx}`}>
        {boldParts.map((bPart, bIdx) => {
          if (bPart.startsWith('**') && bPart.endsWith('**') && bPart.length > 4) {
            return (
              <strong key={`b-${bIdx}`} className="font-semibold text-ink-primary">
                {bPart.slice(2, -2)}
              </strong>
            );
          }

          const italicParts = bPart.split(/(\*[^*]+\*)/g);
          return (
            <React.Fragment key={`it-${bIdx}`}>
              {italicParts.map((iPart, iIdx) => {
                if (iPart.startsWith('*') && iPart.endsWith('*') && iPart.length > 2) {
                  return (
                    <em key={`i-${iIdx}`} className="italic text-ink-primary/95">
                      {iPart.slice(1, -1)}
                    </em>
                  );
                }
                return iPart;
              })}
            </React.Fragment>
          );
        })}
      </React.Fragment>
    );
  });
}

export default MarkdownRenderer;
