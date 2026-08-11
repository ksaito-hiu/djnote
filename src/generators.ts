/**
 * 「要求されたリソースの実体が無いとき、それを生成できる元ファイルを
 * 探して作る」という仕組みの定義。
 *
 * Generator は「どの media type を作れるか」を軸に宣言する。
 * 拡張子は、拡張子つきの URL（/abc.html）を解決するための別名として持つ。
 * 拡張子なしの URL（/metadata）は Accept ヘッダで media type を選ぶ。
 */

import { readFile } from "node:fs/promises";

import { renderDocument } from "./render.js";
import type { DocumentOptions } from "./render.js";

export interface GeneratorContext {
  /** 生成対象の絶対パス（例: /work/abc.html） */
  targetPath: string;
  /** 元ファイルの絶対パス（例: /work/abc.dj） */
  sourcePath: string;
  /** 実際に選ばれた media type（例: "text/html"） */
  mediaType: string;
  options: DocumentOptions;
  /** 変換中の警告を伝える */
  warn(message: string): void;
}

export interface Generator {
  /** ログ表示用の名前 */
  name: string;
  /** 生成できる media type（charset を含めない。小文字） */
  mediaType: string;
  /** 対応する拡張子（先頭の . を含む。小文字） */
  extension: string;
  /** 元ファイルの拡張子（先頭の . を含む。小文字） */
  source: string;
  /**
   * サーバ側の優先度 0.0〜1.0（既定 1）。
   * クライアントが Accept でワイルドカードしか送ってこなかったとき、
   * どの表現を既定にするかの決め手になる。
   */
  quality?: number;
  build(context: GeneratorContext): Promise<string | Buffer>;
}

export const djotToHtml: Generator = {
  name: "djot → html",
  mediaType: "text/html",
  extension: ".html",
  source: ".dj",
  quality: 1,
  async build({ sourcePath, options, warn }) {
    const source = await readFile(sourcePath, "utf8");
    const { html, warnings } = renderDocument(source, options);
    for (const warning of warnings) {
      warn(
        warning.line === undefined
          ? warning.message
          : `${warning.line}: ${warning.message}`,
      );
    }
    return html;
  },
};

export const defaultGenerators: readonly Generator[] = [djotToHtml];

/** 指定した拡張子を生成できる Generator を列挙する */
export function generatorsForExtension(
  generators: readonly Generator[],
  extension: string,
): Generator[] {
  const wanted = extension.toLowerCase();
  return generators.filter((generator) => generator.extension === wanted);
}

/** 指定した media type を生成できる Generator を列挙する */
export function generatorsForMediaType(
  generators: readonly Generator[],
  mediaType: string,
): Generator[] {
  const wanted = mediaType.toLowerCase();
  return generators.filter((generator) => generator.mediaType === wanted);
}
