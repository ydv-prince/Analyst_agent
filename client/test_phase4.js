import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name} - ${err.message}`);
    failed++;
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`[PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`[FAIL] ${name} - ${err.message}`);
    failed++;
  }
}

async function runTests() {
  console.log('='.repeat(70));
  console.log('PHASE 4 PRODUCTION UI ARCHITECTURE & INTEGRATION TEST SUITE');
  console.log('='.repeat(70));

  // 1. Production Build Check
  test('1. Production Build Output Verification', () => {
    const distHtml = path.join(__dirname, 'dist', 'index.html');
    assert.strictEqual(fs.existsSync(distHtml), true, 'dist/index.html must exist');
    const htmlContent = fs.readFileSync(distHtml, 'utf-8');
    assert.ok(htmlContent.includes('Analyst Agent'), 'Page title must be preserved');
    assert.ok(htmlContent.includes('JetBrains+Mono'), 'Monospace data typography must be loaded');
  });

  // 2. Component Exports & Pure Dataset Parser Verification (awaited!)
  await asyncTest('2. Screen Modules & Dataset Profile Parser Verification', async () => {
    const moduleChecks = [
      { rel: 'src/pages/HomePage.jsx', symbol: 'export function HomePage' },
      { rel: 'src/pages/ChatPage.jsx', symbol: 'export function ChatPage' },
      { rel: 'src/pages/SettingsPage.jsx', symbol: 'export function SettingsPage' },
      { rel: 'src/components/AuthPage.jsx', symbol: 'export function AuthPage' },
      { rel: 'src/components/AppShell.jsx', symbol: 'export function AppShell' },
      { rel: 'src/components/DatasetInspector.jsx', symbol: 'export function DatasetInspector' },
      { rel: 'src/components/ConfirmDialog.jsx', symbol: 'export function ConfirmDialog' },
      { rel: 'src/components/MarkdownRenderer.jsx', symbol: 'export function MarkdownRenderer' }
    ];

    for (const item of moduleChecks) {
      const fullPath = path.join(__dirname, item.rel);
      assert.strictEqual(fs.existsSync(fullPath), true, `${item.rel} must exist`);
      const src = fs.readFileSync(fullPath, 'utf-8');
      assert.ok(src.includes(item.symbol), `${item.rel} must declare ${item.symbol}`);
    }

    const { parseDatasetProfile, formatBytes, serializeTableToCsv } = await import(
      './src/utils/datasetParser.js'
    );
    const sampleSummary = [
      'File: metrics.csv (CSV)',
      'Shape: 100 rows x 2 columns',
      'Columns:',
      '- region (string, nulls=5)',
      '- revenue (number, nulls=0) [min=10.5, max=900.25, mean=245.1]',
      'Sample rows (first 2):',
      '{"region":"APAC","revenue":"410.00"}',
      '{"region":"EMEA","revenue":"180.50"}'
    ].join('\n');

    const parsed = parseDatasetProfile(sampleSummary, {
      originalName: 'metrics.csv',
      format: 'csv',
      sizeBytes: 2048,
      rowCount: 100,
      columnCount: 2
    });

    assert.strictEqual(parsed.columns.length, 2);
    assert.strictEqual(parsed.columns[0].name, 'region');
    assert.strictEqual(parsed.columns[0].completenessPct, 95);
    assert.strictEqual(parsed.columns[1].type, 'number');
    assert.strictEqual(parsed.columns[1].mean, 245.1);
    assert.strictEqual(parsed.sampleRows.length, 2);
    assert.strictEqual(formatBytes(2048), '2.0 KB');
    assert.strictEqual(serializeTableToCsv(['a', 'b'], [['1', 'x,y']]), 'a,b\r\n1,"x,y"');
  });

  // 3. Home Workspace Overview Inspection
  test('3. Home Workspace Overview & Live Session Catalog Parity', () => {
    const homeSrc = fs.readFileSync(path.join(__dirname, 'src', 'pages', 'HomePage.jsx'), 'utf-8');
    assert.ok(homeSrc.includes('Workspace Overview'), 'Must contain Workspace Overview title');
    assert.ok(homeSrc.includes('Statistical') && homeSrc.includes('Analysis'), 'Must contain Statistical Analysis blueprint');
    assert.ok(homeSrc.includes('Visual') && homeSrc.includes('Charts'), 'Must contain Visual Charts blueprint');
    assert.ok(homeSrc.includes('Data') && homeSrc.includes('Cleaning'), 'Must contain Data Cleaning blueprint');
    assert.ok(homeSrc.includes('Deep') && homeSrc.includes('Insights'), 'Must contain Deep Insights blueprint');
    assert.ok(homeSrc.includes('Recent Analysis'), 'Must contain Recent Analysis section');
    assert.ok(homeSrc.includes('No recent analysis history'), 'Must preserve empty state copy');
    assert.ok(homeSrc.includes('New Analysis'), 'Must contain New Analysis CTA');
    assert.ok(homeSrc.includes('startNewSession'), 'New Analysis must trigger startNewSession');
    assert.ok(homeSrc.includes('loadSession'), 'Session table rows must open existing sessions via loadSession');
  });

  // 4. Chat Workbench & Multi-Provider Dataset Inspector Inspection
  test('4. Chat Workbench, Multi-Provider Config & Dataset Inspector Parity', () => {
    const chatSrc = fs.readFileSync(path.join(__dirname, 'src', 'pages', 'ChatPage.jsx'), 'utf-8');
    assert.ok(chatSrc.includes('Analysis Session'), 'Must contain Analysis Session fallback title');
    assert.ok(chatSrc.includes('currentSession?.model'), 'Must display active session model');
    assert.ok(chatSrc.includes('clearHistory'), 'Must integrate clearHistory action');
    assert.ok(chatSrc.includes('Ready to analyze'), 'Must contain empty state headline');
    assert.ok(chatSrc.includes('Upload a dataset or ask a question to begin.'), 'Must contain empty state subtitle');
    assert.ok(chatSrc.includes("I've uploaded ${file.name}. Please analyze it."), 'Must populate dataset prompt draft');
    assert.ok(chatSrc.includes('accept=".csv,.tsv,.json,.ndjson"'), 'Must match backend-supported dataset formats');
    assert.ok(chatSrc.includes('eligibleModels.length === 0'), 'Must derive certification dynamically across all 4 certified providers');
    assert.ok(chatSrc.includes('DatasetInspector'), 'Must mount DatasetInspector drawer');
    assert.ok(chatSrc.includes('MarkdownRenderer'), 'Must render messages through MarkdownRenderer');
    assert.ok(chatSrc.includes('Thinking...'), 'Must render thinking indicator during loading state');
    assert.ok(chatSrc.includes('Type a message...'), 'Must preserve input placeholder prefix');
  });

  // 5. Settings Screen Parity & Credential Isolation
  test('5. Settings Screen Parity & Credential Isolation', () => {
    const settingsSrc = fs.readFileSync(path.join(__dirname, 'src', 'pages', 'SettingsPage.jsx'), 'utf-8');
    assert.ok(settingsSrc.includes('API Configuration'), 'Must contain API Configuration header');
    assert.ok(settingsSrc.includes('Mistral API Key'), 'Must contain Mistral API Key field');
    assert.ok(settingsSrc.includes('gemini-4-carbon'), 'Must display certified Gemini model');
    assert.ok(settingsSrc.includes('claude-sonnet-5-5'), 'Must display certified Anthropic model');
    assert.ok(settingsSrc.includes('Agent Preferences'), 'Must contain Agent Preferences header');
    assert.ok(settingsSrc.includes('mistral-large-latest'), 'Must display mistral-large-latest');
    assert.ok(settingsSrc.includes('Advanced Reasoning'), 'Must contain Advanced Reasoning toggle');
    assert.ok(settingsSrc.includes('Streaming Responses'), 'Must contain Streaming Responses toggle');
    assert.ok(settingsSrc.includes('About'), 'Must contain About header');
    assert.ok(settingsSrc.includes('2.0.0'), 'Must display Version 2.0.0');
    assert.ok(settingsSrc.includes('Save Configuration'), 'Must contain Save Configuration button');
    assert.ok(settingsSrc.includes('Settings saved successfully'), 'Must confirm save with success toast');
    assert.ok(settingsSrc.includes('ConfirmDialog'), 'Must replace native window.confirm with accessible ConfirmDialog');
    assert.ok(!settingsSrc.includes('window.confirm'), 'Must not invoke blocking window.confirm');
    assert.ok(!settingsSrc.includes('MISTRAL_API_KEY'), 'Must not hardcode or read raw API key in client');
    assert.ok(!settingsSrc.includes('••••••••'), 'Must not contain fabricated masked API key representation');
    assert.ok(settingsSrc.includes('aria-disabled={true}'), 'Must preserve inert toggle behavior');
  });

  // 6. Zero-Dependency Markdown Renderer Verification
  test('6. Markdown Renderer Syntax, Copy & Table CSV Export Support', () => {
    const mdSrc = fs.readFileSync(path.join(__dirname, 'src', 'components', 'MarkdownRenderer.jsx'), 'utf-8');
    assert.ok(mdSrc.includes('```'), 'Must support fenced code blocks');
    assert.ok(mdSrc.includes('table'), 'Must support table rendering');
    assert.ok(mdSrc.includes('Export CSV'), 'Must support table CSV export');
    assert.ok(mdSrc.includes('# '), 'Must support H1/H2/H3/H4 headings');
    assert.ok(mdSrc.includes('code'), 'Must style inline code in monospace');
    assert.ok(mdSrc.includes('**'), 'Must support bold styling');
    assert.ok(!mdSrc.includes('dangerouslySetInnerHTML'), 'Must never inject raw HTML');
  });

  // 7. Navigation & Auth Gate Integration in Root App
  test('7. App Navigation State Machine & Authentication Gate', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, 'src', 'App.jsx'), 'utf-8');
    assert.ok(appSrc.includes('SCREENS.CHAT'), 'Must route to ChatPage on CHAT screen');
    assert.ok(appSrc.includes('SCREENS.SETTINGS'), 'Must route to SettingsPage on SETTINGS screen');
    assert.ok(appSrc.includes('SCREENS.HOME'), 'Must route to HomePage on HOME screen');
    assert.ok(appSrc.includes('AuthPage'), 'Must gate unauthenticated users with AuthPage');
    assert.ok(appSrc.includes('AppShell'), 'Must wrap authenticated screens in AppShell');
    assert.ok(appSrc.includes('AgentProvider'), 'Must wrap application in AgentProvider');
  });

  // 8. Obsidian Precision Dark Theme Token Compliance
  test('8. Obsidian Precision Dark Theme Palette Compliance', () => {
    const tailwindConfig = fs.readFileSync(path.join(__dirname, 'tailwind.config.js'), 'utf-8');
    assert.ok(tailwindConfig.includes('#090A0C'), 'Must define deep obsidian canvas #090A0C');
    assert.ok(tailwindConfig.includes('#0E1014'), 'Must define panel elevation #0E1014');
    assert.ok(tailwindConfig.includes('#13161C'), 'Must define surface elevation #13161C');
    assert.ok(tailwindConfig.includes('#5E6AD2'), 'Must define restrained interactive accent #5E6AD2');
  });

  console.log('='.repeat(70));
  console.log(`PHASE 4 TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('='.repeat(70));

  process.exit(failed > 0 ? 1 : 0);
}

runTests();
