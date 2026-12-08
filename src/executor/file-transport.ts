import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import { rmSync } from 'fs';
import * as os from 'os';
import * as path from 'path';

let tmpDir: string | null = null;

const BOM = '\uFEFF';

export interface TempFiles {
  id: string;
  paramsPath: string;
  scriptPath: string;
  /** macOS: AppleScript (.scpt) / Windows: PowerShell (.ps1) */
  runnerPath: string;
  resultPath: string;
}

export async function ensureTmpDir(): Promise<void> {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'illustrator-mcp-'));
}

export function createTempFiles(runnerExt?: 'ps1' | 'vbs' | 'scpt'): TempFiles {
  if (!tmpDir) throw new Error('Temp directory not initialized. Call ensureTmpDir() first.');
  const id = randomUUID();
  const ext = runnerExt ?? (process.platform === 'win32' ? 'ps1' : 'scpt');
  return {
    id,
    paramsPath: path.join(tmpDir, `params-${id}.json`),
    scriptPath: path.join(tmpDir, `script-${id}.jsx`),
    runnerPath: path.join(tmpDir, `run-${id}.${ext}`),
    resultPath: path.join(tmpDir, `result-${id}.json`),
  };
}

/**
 * ES3 の ExtendScript は文字列リテラル内の生の U+2028 / U+2029 を行終端子とみなし
 * SyntaxError になる（実機確認済み。Word / PDF からのコピペで混入する）ため \u エスケープする。
 */
export function toJsxSafeJson(value: unknown): string {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export async function writeParams(paramsPath: string, params: unknown): Promise<void> {
  await fs.writeFile(paramsPath, toJsxSafeJson(params ?? {}), 'utf-8');
}

export async function writeJsx(scriptPath: string, jsxCode: string): Promise<void> {
  await fs.writeFile(scriptPath, BOM + jsxCode, 'utf-8');
}

/**
 * AppleScript の Apple Event 既定タイムアウトは 120 秒で、超えると
 * 「AppleEvent timed out (-1712)」になる。tell ブロックを with timeout で
 * 包まないと ILLUSTRATOR_MCP_TIMEOUT_NORMAL / _HEAVY を 120 秒以上にしても
 * 効かない（実測: フォント 2000 以上の環境では初回のテキスト生成が 120 秒を超える）。
 * execFile 側の制限より長く取り、先に execFile のタイムアウトを発火させて
 * 分かりやすいメッセージを返す。
 */
const APPLE_EVENT_TIMEOUT_MARGIN_SEC = 60;

export function appleEventTimeoutSeconds(timeoutMs: number): number {
  return Math.ceil(timeoutMs / 1000) + APPLE_EVENT_TIMEOUT_MARGIN_SEC;
}

/** macOS 用 AppleScript 生成 */
export async function writeAppleScript(
  scptPath: string,
  scriptPath: string,
  options?: { activate?: boolean; appPath?: string; timeoutMs?: number },
): Promise<void> {
  const escaped = scriptPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const activateLine = options?.activate ? '\n  activate' : '';
  const jsxLine = `  do javascript of file "${escaped}"`;

  let script: string;
  if (options?.appPath) {
    // appPath 指定時: フルパスで tell して特定バージョンに接続
    // 複数バージョン同時起動時でも正しいバージョンに接続できる
    const appPathEscaped = options.appPath.replace(/"/g, '\\"');
    script = [
      `tell application "${appPathEscaped}"${activateLine}`,
      jsxLine,
      'end tell',
    ].join('\n');
  } else {
    // デフォルト: 通常の接続
    script = [
      `tell application "Adobe Illustrator"${activateLine}`,
      jsxLine,
      'end tell',
    ].join('\n');
  }

  const timeoutMs = options?.timeoutMs;
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    script = [
      `with timeout of ${appleEventTimeoutSeconds(timeoutMs)} seconds`,
      script,
      'end timeout',
    ].join('\n');
  }

  await fs.writeFile(scptPath, script, 'utf-8');
}

/** Windows 用 PowerShell スクリプト生成 */
export async function writePowerShellScript(
  ps1Path: string,
  scriptPath: string,
  options?: { activate?: boolean; appPath?: string },
): Promise<void> {
  // ExtendScript の File() はスラッシュ区切りを要求
  const jsxPathForward = scriptPath.replace(/\\/g, '/');
  const jsxPathEscaped = jsxPathForward.replace(/'/g, "\\'");

  // appPath 指定時: 起動済みイラレがなければ指定バージョンを起動
  // COM はバージョン別 ProgID がないため、複数バージョン同時起動時の切り替えは不可
  const launchLines = options?.appPath
    ? [
      '  # 起動済みの Illustrator があればそちらを優先',
      '  if (-not (Get-Process -Name "Illustrator" -ErrorAction SilentlyContinue)) {',
      `    Start-Process "${options.appPath.replace(/"/g, '`"')}"`,
      '    Start-Sleep -Seconds 5',
      '  }',
    ]
    : [];

  // Illustrator 2026+ では COM の Visible プロパティが read-only のため、
  // フォアグラウンド化には WScript.Shell の AppActivate を使う
  const activateLines = options?.activate
    ? [
      '  try {',
      '    $wsh = New-Object -ComObject "WScript.Shell"',
      '    $wsh.AppActivate("Adobe Illustrator") | Out-Null',
      '  } catch {}',
    ]
    : [];

  const lines = [
    'try {',
    ...launchLines,
    '  $ai = New-Object -ComObject "Illustrator.Application" -ErrorAction Stop',
    ...activateLines,
    `  $ai.DoJavaScript("$.evalFile(new File('${jsxPathEscaped}'))")`,
    '} catch {',
    '  Write-Error "Illustrator COM automation failed: $_"',
    '  exit 1',
    '}',
  ];
  await fs.writeFile(ps1Path, lines.join('\n'), 'utf-8');
}

/**
 * cscript (Windows Script Host) ブリッジ用の環境変数名。
 * Photoshop MCP と同じ方式: パスは .vbs 本文に埋め込まず、プロセス環境変数で渡す。
 * .vbs は ASCII のみ、結果は UTF-16 LE で書き出す（WSH が ANSI 変換で壊さないため）。
 */
export const VBS_JSX_ENV = 'ILLUSTRATOR_MCP_JSX';
export const VBS_RESULT_ENV = 'ILLUSTRATOR_MCP_RESULT';
export const VBS_APP_ENV = 'ILLUSTRATOR_MCP_APP';

/**
 * Windows 用 cscript ブリッジ（.vbs）を生成する。
 *
 * PowerShell + `New-Object -ComObject` は、イラレ側にモーダルダイアログが残っている／
 * COM の起動待ちに入ると 30 秒では返らず「Script execution timed out」だけが返る。
 * Photoshop MCP は cscript + WSH の `CreateObject(...)` で同じことをしており、
 * 失敗時は Err.Description を結果ファイルに書き戻すので原因がそのまま見える。
 * ここではその方式をそのまま移植している。
 */
export async function writeVbsScript(vbsPath: string, _scriptPath: string): Promise<void> {
  // JSX パスは .vbs に埋め込まず環境変数で渡す（非 ASCII のユーザー名でも壊れないように）
  const lines = [
    'On Error Resume Next',
    'Dim shell, jsxPath, outFile, appPath, ai, result, jsxForJs, errNum, errMsg',
    '',
    'Sub WriteErrorJson(msg)',
    '    Dim fso, stream, safe',
    '    safe = Replace(Replace(Replace(Replace(Replace(CStr(msg), "\\", "\\\\"), """", "\\"""), vbCrLf, " "), vbCr, " "), vbLf, " ")',
    '    Set fso = CreateObject("Scripting.FileSystemObject")',
    '    Set stream = fso.CreateTextFile(outFile, True, True)',
    '    stream.Write "{""error"":true,""message"":""" & safe & """}"',
    '    stream.Close',
    '    WScript.Echo "ERROR: " & msg',
    'End Sub',
    '',
    'Set shell = CreateObject("WScript.Shell")',
    `jsxPath = shell.Environment("PROCESS")("${VBS_JSX_ENV}")`,
    `outFile = shell.Environment("PROCESS")("${VBS_RESULT_ENV}")`,
    `appPath = shell.Environment("PROCESS")("${VBS_APP_ENV}")`,
    '',
    'If jsxPath = "" Or outFile = "" Then',
    '    WScript.Echo "ERROR: Missing Illustrator script paths"',
    '    WScript.Quit 1',
    'End If',
    '',
    'Err.Clear',
    'Set ai = CreateObject("Illustrator.Application")',
    'errNum = Err.Number',
    'errMsg = Err.Description',
    '',
    "' 起動していない場合: 指定バージョンを /Automation で起動して 1 度だけ再試行",
    'If errNum <> 0 And appPath <> "" Then',
    '    Err.Clear',
    '    shell.Run """" & appPath & """ /Automation", 1, False',
    '    WScript.Sleep 12000',
    '    Err.Clear',
    '    Set ai = CreateObject("Illustrator.Application")',
    '    errNum = Err.Number',
    '    errMsg = Err.Description',
    'End If',
    '',
    'If errNum <> 0 Then',
    '    WriteErrorJson "Failed to connect to Illustrator (" & errNum & ") - " & errMsg',
    '    WScript.Quit 1',
    'End If',
    '',
    'Err.Clear',
    'jsxForJs = Replace(jsxPath, "\\", "/")',
    'jsxForJs = Replace(jsxForJs, "\'", "\\\'")',
    'result = ai.DoJavaScript("$.evalFile(\'" & jsxForJs & "\')")',
    '',
    'If Err.Number <> 0 Then',
    '    WriteErrorJson Err.Description',
    '    WScript.Quit 1',
    'End If',
    '',
    'WScript.Quit 0',
  ];

  // CRLF 固定（cscript は LF のみでも動くが、WSH の慣例に合わせる）
  await fs.writeFile(vbsPath, lines.join('\r\n'), 'ascii');
}

export async function readResult(resultPath: string): Promise<unknown> {
  const raw = await fs.readFile(resultPath, 'utf-8');
  return JSON.parse(raw.replace(/^\uFEFF/, ''));
}

export async function cleanupTempFiles(files: TempFiles): Promise<void> {
  const paths = [
    files.paramsPath,
    files.scriptPath,
    files.runnerPath,
    files.resultPath,
  ];
  const results = await Promise.allSettled(paths.map((p) => fs.unlink(p)));
  results.forEach((result, index) => {
    if (result.status === 'rejected' && !isIgnorableCleanupError(result.reason)) {
      console.warn('Failed to clean up temp file:', paths[index], result.reason);
    }
  });
}

export function cleanupTmpDirSync(): void {
  if (!tmpDir) return;
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    console.warn('Failed to clean up temp directory:', tmpDir, e);
  }
}

function isIgnorableCleanupError(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'ENOENT'
  );
}
