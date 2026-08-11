/**
 * djot に渡す前のテキスト整形。
 *
 * 1. setext 見出し（`====` / `----`）を ATX 見出し（`#` / `##`）に変換する。
 *    djot には setext 見出しが無いため。
 * 2. 入れ子リストの直前に空行を補う。
 *    djot ではブロック要素が段落を中断できないため、入れ子リストの前には
 *    空行が必要になる（`* a` の次行に `  + b` を書いても入れ子にならない）。
 *
 * どちらもコードフェンス（``` / ~~~）の内側では行わない。
 * djot にはインデントコードブロックが無いので、追跡が必要なのはフェンスだけ。
 */

export interface PreprocessOptions {
  /** setext 見出しを ATX に変換する（既定: true） */
  setext?: boolean;
  /** 入れ子リストの前に空行を補う（既定: true） */
  fixNestedLists?: boolean;
}

export interface PreprocessWarning {
  /** 元テキストにおける 1 始まりの行番号 */
  line: number;
  message: string;
}

export interface PreprocessResult {
  text: string;
  warnings: PreprocessWarning[];
  /** 空行補完で挿入された行数。0 なら行番号は元ファイルと一致する */
  insertedLines: number;
  /**
   * 出力行（0 始まり）→ 元テキストの行番号（1 始まり）の対応表。
   * 空行補完で行がずれても警告を元ファイルの行番号で報告できる。
   */
  lineMap: number[];
}

/** 前処理後の行番号を元テキストの行番号に戻す */
export function mapLine(lineMap: number[], line: number): number {
  return lineMap[line - 1] ?? line;
}

const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const SETEXT_H1 = /^[ \t]{0,3}=+[ \t]*$/;
const SETEXT_H2 = /^[ \t]{0,3}-{3,}[ \t]*$/;
const LIST_MARKER = /^([ \t]*)(?:[*+-]|\(?\d+[.)])[ \t]+/;

export function preprocess(
  source: string,
  options: PreprocessOptions = {},
): PreprocessResult {
  const { setext = true, fixNestedLists = true } = options;

  const lines = source.split("\n");
  const out: string[] = [];
  const lineMap: number[] = [];
  const warnings: PreprocessWarning[] = [];

  /** 出力行を 1 行足し、それが元テキストの何行目に由来するか記録する */
  const emit = (text: string, sourceLine: number): void => {
    out.push(text);
    lineMap.push(sourceLine);
  };

  let fenceChar = "";
  let fenceLength = 0;
  let insertedLines = 0;
  /** 現在開いているリストのインデント幅のスタック */
  const listIndents: number[] = [];
  let previousWasBlank = true;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;

    // --- コードフェンスの追跡 -------------------------------------------
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] as string;
      if (fenceChar === "") {
        fenceChar = marker[0] as string;
        fenceLength = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLength) {
        fenceChar = "";
        fenceLength = 0;
      }
      emit(line, i + 1);
      previousWasBlank = false;
      continue;
    }
    if (fenceChar !== "") {
      emit(line, i + 1);
      continue;
    }

    // --- 空行 -----------------------------------------------------------
    if (line.trim() === "") {
      emit(line, i + 1);
      previousWasBlank = true;
      continue;
    }

    // --- setext 見出し ---------------------------------------------------
    const next = lines[i + 1];
    if (setext && next !== undefined && !LIST_MARKER.test(line)) {
      let level = 0;
      if (SETEXT_H1.test(next)) level = 1;
      else if (SETEXT_H2.test(next)) level = 2;

      if (level > 0) {
        if (!previousWasBlank) {
          warnings.push({
            line: i + 1,
            message:
              "見出しの直前が空行ではありません。元は段落全体が見出しになっていた可能性があります",
          });
        }
        emit(`${"#".repeat(level)} ${line.trim()}`, i + 1);
        // 行数を保つため、`====` の行は空行に置き換える
        emit("", i + 2);
        i++;
        previousWasBlank = true;
        listIndents.length = 0;
        continue;
      }
    }

    // --- 入れ子リストの前の空行補完 ---------------------------------------
    const marker = LIST_MARKER.exec(line);
    if (marker) {
      const indent = (marker[1] as string).replace(/\t/g, "    ").length;
      const top = listIndents[listIndents.length - 1];

      if (top !== undefined && indent > top) {
        if (!previousWasBlank) {
          if (fixNestedLists) {
            emit("", i + 1);
            insertedLines++;
          } else {
            warnings.push({
              line: i + 1,
              message:
                "入れ子リストの直前に空行がありません。djot では入れ子になりません",
            });
          }
        }
        listIndents.push(indent);
      } else {
        while (
          listIndents.length > 0 &&
          (listIndents[listIndents.length - 1] as number) >= indent
        ) {
          listIndents.pop();
        }
        listIndents.push(indent);
      }

      emit(line, i + 1);
      previousWasBlank = false;
      continue;
    }

    // --- それ以外の行 -----------------------------------------------------
    if (previousWasBlank && !/^[ \t]/.test(line)) {
      // インデントの無い新しいブロックが始まったのでリスト文脈を閉じる
      listIndents.length = 0;
    }
    emit(line, i + 1);
    previousWasBlank = false;
  }

  return { text: out.join("\n"), warnings, insertedLines, lineMap };
}
