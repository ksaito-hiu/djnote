import { parse, renderHTML } from "@djot/djot";
import type { AstNode, Doc } from "@djot/djot";

import { extractMetadata } from "./metadata.js";
import type { Metadata } from "./metadata.js";
import { mapLine, preprocess } from "./preprocess.js";
import type { PreprocessOptions, PreprocessWarning } from "./preprocess.js";
import { applyAncestorAttributes } from "./ancestor-attributes.js";
import type {
  AncestorAttributeOptions,
  AncestorAttributeWarning,
} from "./ancestor-attributes.js";

export interface NoteOptions
  extends PreprocessOptions,
    AncestorAttributeOptions {
  /**
   * AST に位置情報を残したまま返す（既定: false）。
   * 位置情報は常に内部的には取得しており、警告の行番号に使う。
   * true にすると HTML 出力に data-startpos / data-endpos が付くので注意。
   */
  keepSourcePositions?: boolean;
}

type PositionalNode = { pos?: unknown; children?: unknown };

/** レンダリング時に data-startpos が出力されないよう pos を落とす */
function stripSourcePositions(node: PositionalNode): void {
  delete node.pos;
  const children = node.children;
  if (Array.isArray(children)) {
    for (const child of children) stripSourcePositions(child as PositionalNode);
  }
}

export type Warning = PreprocessWarning | AncestorAttributeWarning;

export interface ParsedNote {
  meta: Metadata;
  doc: Doc;
  warnings: Warning[];
  /** 前処理後の djot テキスト。移行用に取り出せる */
  djot: string;
}

/** メタデータ抽出 → 前処理 → djot パース → 祖先属性の適用 */
export function parseNote(source: string, options: NoteOptions = {}): ParsedNote {
  const { meta, body } = extractMetadata(source);
  const pre = preprocess(body, options);

  const parseWarnings: Warning[] = [];

  // Turtle は空行でメタデータブロックが切れやすいので、途中で終わっていないか見る
  const turtle = meta["turtle"];
  if (turtle !== undefined && turtle !== "" && !/\.\s*$/.test(turtle)) {
    parseWarnings.push({
      message:
        "turtle が '.' で終わっていません。値の途中に空行があるとメタデータがそこで終了します",
    });
  }
  const doc = parse(pre.text, {
    sourcePositions: true,
    warn: (warning) => {
      parseWarnings.push({
        message: warning.message,
        ...(warning.sourceLoc === undefined
          ? {}
          : { line: warning.sourceLoc.line }),
      });
    },
  });

  const attributeWarnings = applyAncestorAttributes(doc, options);

  if (options.keepSourcePositions !== true) {
    stripSourcePositions(doc as PositionalNode);
    for (const footnote of Object.values(doc.footnotes ?? {})) {
      stripSourcePositions(footnote as PositionalNode);
    }
  }

  // 前処理で行がずれている可能性があるので、元テキストの行番号に戻す
  const shifted = [...parseWarnings, ...attributeWarnings].map((warning) =>
    warning.line === undefined
      ? warning
      : { ...warning, line: mapLine(pre.lineMap, warning.line) },
  );

  return {
    meta,
    doc,
    djot: pre.text,
    warnings: [...pre.warnings, ...shifted],
  };
}

export interface BodyResult {
  meta: Metadata;
  /** <body> の中身に相当する HTML 断片 */
  html: string;
  warnings: Warning[];
}

/**
 * <body> の内部だけを生成する。
 * 既存のテンプレートエンジンや静的サイトジェネレータに差し込む用途向け。
 */
export function renderBody(source: string, options: NoteOptions = {}): BodyResult {
  const { meta, doc, warnings } = parseNote(source, options);
  return { meta, html: renderBodyFromDoc(doc), warnings };
}

/** すでに parseNote 済みの doc から HTML 断片を作る */
export function renderBodyFromDoc(doc: Doc): string {
  return renderHTML(doc);
}

export type MathRenderer = "mathjax" | "katex" | "none";

export interface DocumentOptions extends NoteOptions {
  /** <html lang="..."> 既定: メタデータの lang、無ければ "ja" */
  lang?: string;
  /** <title>。既定: メタデータの title */
  title?: string;
  /** 追加するスタイルシートの URL。メタデータの css（カンマ区切り）とマージされる */
  css?: string[];
  /** 追加するスクリプトの URL。メタデータの javascript（カンマ区切り）とマージされる */
  javascript?: string[];
  /** スクリプトに defer を付ける（既定: true） */
  defer?: boolean;
  /** メタデータの turtle を <script type="text/turtle"> として埋め込む（既定: true） */
  embedTurtle?: boolean;
  /** 数式の描画方法。既定: "mathjax"（数式が無い文書では何も挿入しない） */
  math?: MathRenderer;
  /** <body> に付けるクラス */
  bodyClass?: string;
  /** <head> の末尾に差し込む生の HTML */
  head?: string;
}

export interface DocumentResult {
  meta: Metadata;
  html: string;
  warnings: Warning[];
}

/** 専用の扱いをするため <meta name> には出さないキー */
const RESERVED_KEYS = new Set(["title", "lang", "css", "javascript", "turtle"]);

const NAMED_META: Record<string, string> = {
  author: "author",
  description: "description",
  keywords: "keywords",
  date: "date",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** カンマ区切りの URL リストを配列にする */
function splitList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

/**
 * <script> の中身として安全にする。
 * Turtle に "</script" が現れることはまず無いが、現れると要素が閉じてしまうため。
 */
function guardScriptText(text: string): string {
  return text.replace(/<\/(script)/gi, "<\\/$1");
}

function containsMath(node: AstNode): boolean {
  if (node.tag === "inline_math" || node.tag === "display_math") return true;
  const children = (node as { children?: AstNode[] }).children;
  if (!Array.isArray(children)) return false;
  return children.some(containsMath);
}

function mathHead(renderer: MathRenderer): string {
  if (renderer === "mathjax") {
    return [
      '<script src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js" async></script>',
    ].join("\n");
  }
  if (renderer === "katex") {
    return [
      '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css">',
      '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>',
      '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"',
      '        onload="renderMathInElement(document.body, { delimiters: [',
      "          { left: '\\\\(', right: '\\\\)', display: false },",
      "          { left: '\\\\[', right: '\\\\]', display: true }] })\"></script>",
    ].join("\n");
  }
  return "";
}

/** 完全な HTML 文書を生成する */
export function renderDocument(
  source: string,
  options: DocumentOptions = {},
): DocumentResult {
  const { meta, doc, warnings } = parseNote(source, options);
  const body = renderBodyFromDoc(doc);

  const lang = options.lang ?? meta["lang"] ?? "ja";
  const title = options.title ?? meta["title"] ?? "";

  const stylesheets = [...splitList(meta["css"]), ...(options.css ?? [])];
  const scripts = [
    ...splitList(meta["javascript"]),
    ...(options.javascript ?? []),
  ];

  const head: string[] = ['<meta charset="utf-8">'];
  head.push(
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
  );
  if (title) head.push(`<title>${escapeHtml(title)}</title>`);

  for (const [key, value] of Object.entries(meta)) {
    if (RESERVED_KEYS.has(key)) continue;
    const name = NAMED_META[key] ?? key;
    head.push(`<meta name="${escapeHtml(name)}" content="${escapeHtml(value)}">`);
  }

  for (const url of stylesheets) {
    head.push(`<link rel="stylesheet" href="${escapeHtml(url)}">`);
  }

  const turtle = meta["turtle"];
  if (turtle && options.embedTurtle !== false) {
    head.push(
      `<script type="text/turtle">\n${guardScriptText(turtle)}\n</script>`,
    );
  }

  const defer = options.defer !== false ? " defer" : "";
  for (const url of scripts) {
    head.push(`<script src="${escapeHtml(url)}"${defer}></script>`);
  }

  const math = options.math ?? "mathjax";
  if (math !== "none" && containsMath(doc)) {
    const snippet = mathHead(math);
    if (snippet) head.push(snippet);
  }

  if (options.head) head.push(options.head);

  const bodyTag = options.bodyClass
    ? `<body class="${escapeHtml(options.bodyClass)}">`
    : "<body>";

  const html = [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtml(lang)}">`,
    "<head>",
    head.map((line) => line).join("\n"),
    "</head>",
    bodyTag,
    body.trimEnd(),
    "</body>",
    "</html>",
    "",
  ].join("\n");

  return { meta, html, warnings };
}
