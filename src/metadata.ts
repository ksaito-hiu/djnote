/**
 * 文書先頭の RFC822 (MultiMarkdown title block) 形式のメタデータを取り出す。
 *
 *   Title: 私のメモ
 *   Author: 健司
 *   Keywords: djot, memo,
 *     複数行にまたがる値
 *
 *   本文はここから
 *
 * - 最初の空行までがメタデータ。
 * - 先頭行が `キー:` の形でなければメタデータ無しと判定する
 *   （"To be or not to be: that is the question." のような本文の誤認を防ぐ）。
 * - 空白始まりの行は RFC822 の folding として直前の値に連結する。
 */

export type Metadata = Record<string, string>;

/**
 * 継続行を改行のまま保持するキー。
 * 通常のキーは RFC822 の folding に従い空白で連結するが、
 * turtle のように行構造に意味がある値はそのまま残す。
 */
export const DEFAULT_MULTILINE_KEYS: readonly string[] = ["turtle"];

/** キーに使える文字を ASCII に限定し、日本語で始まる本文の誤検出を防ぐ */
const KEY_LINE = /^([A-Za-z][A-Za-z0-9 _-]*):[ \t]*(.*)$/;

export interface MetadataResult {
  /** 正規化済みキー（小文字・空白とアンダースコアを除去）→ 値 */
  meta: Metadata;
  /** メタデータ部を同数の空行に置換した本文。行番号が元ファイルと一致する */
  body: string;
  /** メタデータ部が占めていた行数（終端の空行を含む）。0 ならメタデータ無し */
  consumedLines: number;
}

/** `Custom Field` → `customfield` */
export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[ _-]/g, "");
}

export interface ExtractOptions {
  /** 継続行を改行のまま保持するキー（既定: DEFAULT_MULTILINE_KEYS） */
  multilineKeys?: readonly string[];
}

/** 継続行の共通インデントを取り除く */
function dedent(lines: string[]): string[] {
  const indents = lines
    .filter((line) => line.trim() !== "")
    .map((line) => (/^[ \t]*/.exec(line)?.[0] ?? "").replace(/\t/g, "    ").length);
  const shortest = indents.length === 0 ? 0 : Math.min(...indents);
  return lines.map((line) => line.replace(/\t/g, "    ").slice(shortest));
}

export function extractMetadata(
  source: string,
  options: ExtractOptions = {},
): MetadataResult {
  const multiline = new Set(options.multilineKeys ?? DEFAULT_MULTILINE_KEYS);
  const lines = source.split("\n");
  const first = lines[0] ?? "";
  if (!KEY_LINE.test(first)) {
    return { meta: {}, body: source, consumedLines: 0 };
  }

  /** キー → 値の行（先頭行 + 継続行） */
  const collected = new Map<string, string[]>();
  let currentKey = "";
  let index = 0;

  for (; index < lines.length; index++) {
    const line = lines[index] ?? "";

    // 空行 = メタデータブロックの終端（複数行キーの値にも空行は入れられない）
    if (line.trim() === "") {
      index++;
      break;
    }

    const matched = KEY_LINE.exec(line);
    if (matched) {
      currentKey = normalizeKey(matched[1] as string);
      collected.set(currentKey, [(matched[2] as string).trimEnd()]);
      continue;
    }

    // folding（継続行）
    if (/^[ \t]/.test(line) && currentKey !== "") {
      collected.get(currentKey)?.push(line.trimEnd());
      continue;
    }

    // キーでも継続行でもない行が現れた = メタデータではなかった
    return { meta: {}, body: source, consumedLines: 0 };
  }

  const meta: Metadata = {};
  for (const [key, valueLines] of collected) {
    if (multiline.has(key)) {
      const [head = "", ...rest] = valueLines;
      const parts = dedent(rest);
      if (head.trim() !== "") parts.unshift(head.trim());
      meta[key] = parts.join("\n").replace(/^\n+|\s+$/g, "");
    } else {
      meta[key] = valueLines
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .join(" ");
    }
  }

  // 行番号を保つため、消費した行数だけ空行を置く
  const body = "\n".repeat(index) + lines.slice(index).join("\n");
  return { meta, body, consumedLines: index };
}
