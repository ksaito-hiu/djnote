#!/usr/bin/env node
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { parseNote, renderBody, renderDocument } from "./render.js";
import type { DocumentOptions, MathRenderer, Warning } from "./render.js";
import { DEFAULT_PORT, startNoteServer } from "./server.js";

const USAGE = `djnote — djot ベースのメモ/講義資料を HTML に変換する

  djnote [options] <file...>
  cat note.dj | djnote
  djnote --server [--port 4000]

  -o を付けない場合、入力ファイルの拡張子を出力形式に置き換えたファイルを
  同じ場所に作る（note.dj → note.html）。出力先が既にあるときは何もせず
  停止する（--overwrite で上書き）。

Server
      --server          簡易 Web サーバを起動する（Ctrl-C で終了）
      --port <n>        待ち受けポート（既定: 4000）
      --host <addr>     待ち受けアドレス（既定: 127.0.0.1）

  カレントディレクトリのファイルをそのまま配信し、要求されたファイルが
  無いときは生成できる元ファイルを探して変換して返す（abc.html → abc.dj）。

Options
  -o, --out <path>      出力先。複数入力ならディレクトリとして扱う
      --overwrite       既存の出力ファイルを警告なしで上書きする
      --stdout          標準出力に書き出す
      --body            <body> の中身だけを出力する
      --emit-djot       前処理後の djot を出力する（一括正規化用）
      --count-sections  up= の段数に自動生成された <section> を含める
      --no-setext       setext 見出し（====, ----）の変換を行わない
      --no-fix-lists    入れ子リスト前の空行補完を行わない
      --css <url>       スタイルシートを追加（複数指定可）
      --js <url>        スクリプトを追加（複数指定可）
      --no-defer        スクリプトに defer を付けない
      --no-turtle       メタデータの turtle を埋め込まない
      --math <name>     mathjax | katex | none（既定: mathjax）
      --lang <code>     <html lang>（既定: メタデータの lang、無ければ ja）
  -q, --quiet           警告を表示しない
  -h, --help            このヘルプ
`;

function reportWarnings(label: string, warnings: Warning[]): void {
  for (const warning of warnings) {
    const at = warning.line === undefined ? "" : `:${warning.line}`;
    process.stderr.write(`${label}${at}: ${warning.message}\n`);
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** note.dj → note.html のように、同じ場所で拡張子だけ差し替える */
function siblingOutput(input: string, extension: string): string {
  return join(dirname(input), basename(input, extname(input)) + extension);
}

/**
 * ブラウザが既定で接続を拒否するポート。
 * 6000 は X11 用として Chrome / Firefox の遮断リストに入っている。
 */
const BROWSER_BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679,
  6697, 10080,
]);

function documentOptionsFrom(values: Record<string, unknown>): DocumentOptions {
  return {
    countSections: values["count-sections"] === true,
    setext: values["setext"] !== false,
    fixNestedLists: values["fix-lists"] !== false,
    css: (values["css"] as string[] | undefined) ?? [],
    javascript: (values["js"] as string[] | undefined) ?? [],
    defer: values["defer"] !== false,
    embedTurtle: values["turtle"] !== false,
    math: (values["math"] as MathRenderer | undefined) ?? "mathjax",
    ...(values["lang"] === undefined ? {} : { lang: values["lang"] as string }),
  };
}

function convert(
  source: string,
  values: Record<string, unknown>,
): { text: string; warnings: Warning[] } {
  const options = documentOptionsFrom(values);

  if (values["emit-djot"] === true) {
    const parsed = parseNote(source, options);
    return { text: parsed.djot, warnings: parsed.warnings };
  }
  if (values["body"] === true) {
    const result = renderBody(source, options);
    return { text: `${result.html.trimEnd()}\n`, warnings: result.warnings };
  }
  const result = renderDocument(source, options);
  return { text: result.html, warnings: result.warnings };
}

function outputExtension(values: Record<string, unknown>): string {
  if (values["emit-djot"] === true) return ".dj";
  return ".html";
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string", short: "o" },
      stdout: { type: "boolean", default: false },
      body: { type: "boolean", default: false },
      "emit-djot": { type: "boolean", default: false },
      "count-sections": { type: "boolean", default: false },
      setext: { type: "boolean", default: true },
      "fix-lists": { type: "boolean", default: true },
      css: { type: "string", multiple: true },
      js: { type: "string", multiple: true },
      defer: { type: "boolean", default: true },
      turtle: { type: "boolean", default: true },
      math: { type: "string" },
      lang: { type: "string" },
      server: { type: "boolean", default: false },
      port: { type: "string" },
      host: { type: "string" },
      overwrite: { type: "boolean", default: false },
      quiet: { type: "boolean", short: "q", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }

  const quiet = values.quiet === true;

  // --- サーバ ------------------------------------------------------------
  if (values.server === true) {
    const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`ポート番号が不正です: ${String(values.port)}`);
    }

    const running = await startNoteServer({
      root: process.cwd(),
      port,
      ...(values.host === undefined ? {} : { host: values.host as string }),
      options: documentOptionsFrom(values),
      ...(quiet ? {} : { log: (message) => process.stderr.write(`${message}\n`) }),
    });

    process.stderr.write(
      `djnote: http://${running.host}:${running.port}/ で ${running.root} を配信中\n`,
    );
    if (BROWSER_BLOCKED_PORTS.has(running.port)) {
      process.stderr.write(
        `djnote: 警告 — ポート ${running.port} は Chrome / Firefox が接続を拒否します` +
          " (ERR_UNSAFE_PORT)。--port 6001 などを指定してください\n",
      );
    }
    return;
  }

  // --- stdin ------------------------------------------------------------
  if (positionals.length === 0) {
    const source = await readStdin();
    const { text, warnings } = convert(source, values);
    if (!quiet) reportWarnings("<stdin>", warnings);
    process.stdout.write(text);
    return;
  }

  const toStdout = values.stdout === true;
  const overwrite = values.overwrite === true;

  // --- ファイル ---------------------------------------------------------
  const outIsDirectory =
    values.out !== undefined &&
    (positionals.length > 1 ||
      (await isDirectory(values.out)) ||
      extname(values.out) === "");

  for (const input of positionals) {
    const source = await readFile(input, "utf8");
    const { text, warnings } = convert(source, values);
    if (!quiet) reportWarnings(input, warnings);

    if (toStdout) {
      process.stdout.write(text);
      continue;
    }

    let target: string;

    if (values.out === undefined) {
      // -o が無いときは入力の隣に拡張子を差し替えたファイルを作る
      target = siblingOutput(input, outputExtension(values));

      if (resolve(target) === resolve(input)) {
        throw new Error(
          `${input}: 出力先が入力ファイルと同じになります。--stdout か -o を使ってください`,
        );
      }
      if (!overwrite && (await exists(target))) {
        throw new Error(
          `${target} は既に存在します。上書きするには --overwrite を付けてください`,
        );
      }
    } else {
      // -o で明示された場合はそのまま従う（ビルド先の再生成を妨げないため）
      target = outIsDirectory
        ? join(
            values.out,
            basename(input, extname(input)) + outputExtension(values),
          )
        : values.out;
    }

    await mkdir(dirname(resolve(target)), { recursive: true });
    await writeFile(target, text, "utf8");
    if (!quiet) process.stderr.write(`djnote: ${input} → ${target}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`djnote: ${(error as Error).message}\n`);
  process.exitCode = 1;
});
