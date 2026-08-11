/**
 * HTTP のコンテントネゴシエーション（RFC 9110 §12.5.1）。
 *
 *   Accept: text/html,application/xhtml+xml;q=0.9,text/turtle;q=0.8
 *
 * クライアントが受け取れる media type とその優先度（q 値）を解釈し、
 * サーバ側が用意できる候補（variant）の中から最良のものを選ぶ。
 */

export interface MediaRange {
  type: string;
  subtype: string;
  /** 品質係数 0.0〜1.0。0 は「受け入れない」 */
  q: number;
  /** 具体度。全体ワイルドカード=0、サブタイプのみワイルドカード=1、完全指定=2 */
  specificity: number;
}

const ANY: MediaRange = { type: "*", subtype: "*", q: 1, specificity: 0 };

/**
 * Accept ヘッダを解釈する。
 * ヘッダが無い、または空の場合は「何でも受け取る」とみなす。
 */
export function parseAccept(header: string | undefined): MediaRange[] {
  if (header === undefined || header.trim() === "") return [ANY];

  const ranges: MediaRange[] = [];
  for (const part of header.split(",")) {
    const [rawType = "", ...parameters] = part.split(";");
    const trimmed = rawType.trim().toLowerCase();
    if (trimmed === "") continue;

    const [type = "*", subtype = "*"] = trimmed.split("/");

    let q = 1;
    for (const parameter of parameters) {
      const [name = "", value = ""] = parameter.split("=");
      if (name.trim().toLowerCase() === "q") {
        const parsed = Number.parseFloat(value.trim());
        if (Number.isFinite(parsed)) q = Math.min(Math.max(parsed, 0), 1);
      }
    }

    const specificity = type === "*" ? 0 : subtype === "*" ? 1 : 2;
    ranges.push({ type, subtype, q, specificity });
  }

  return ranges.length === 0 ? [ANY] : ranges;
}

/** media type がその範囲に合致するか */
function matches(mediaType: string, range: MediaRange): boolean {
  const [type = "", subtype = ""] = mediaType.toLowerCase().split("/");
  if (range.type === "*") return true;
  if (range.type !== type) return false;
  return range.subtype === "*" || range.subtype === subtype;
}

export interface AcceptMatch {
  q: number;
  specificity: number;
}

/**
 * ある media type が Accept にどれだけ合致するかを返す。
 * 最も具体的な範囲の q 値を採用する（RFC 9110 の規定どおり）。
 */
export function acceptQuality(
  mediaType: string,
  ranges: readonly MediaRange[],
): AcceptMatch {
  let best: AcceptMatch = { q: 0, specificity: -1 };
  for (const range of ranges) {
    if (!matches(mediaType, range)) continue;
    if (range.specificity > best.specificity) {
      best = { q: range.q, specificity: range.specificity };
    }
  }
  return best;
}

export interface Variant<T> {
  /** 生成物の media type（charset を含まない） */
  mediaType: string;
  /**
   * サーバ側の優先度 0.0〜1.0（Apache でいう qs）。
   * クライアントがワイルドカードしか指定しなかった場合の決め手になる。
   */
  quality: number;
  value: T;
}

export interface Negotiated<T> extends Variant<T> {
  q: number;
}

/**
 * 候補の中から Accept に最も合うものを選ぶ。
 * 受け入れ可能なものが 1 つも無ければ undefined（呼び出し側で 406 にする）。
 */
export function selectVariant<T>(
  variants: readonly Variant<T>[],
  ranges: readonly MediaRange[],
): Negotiated<T> | undefined {
  let best: Negotiated<T> | undefined;
  let bestSpecificity = -1;

  for (const variant of variants) {
    const match = acceptQuality(variant.mediaType, ranges);
    if (match.q <= 0) continue;

    if (
      best === undefined ||
      match.q > best.q ||
      (match.q === best.q && variant.quality > best.quality) ||
      (match.q === best.q &&
        variant.quality === best.quality &&
        match.specificity > bestSpecificity)
    ) {
      best = { ...variant, q: match.q };
      bestSpecificity = match.specificity;
    }
  }

  return best;
}
