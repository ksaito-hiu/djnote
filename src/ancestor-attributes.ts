/**
 * 祖先要素への属性付与。
 *
 *   段落の中に []{up=1 abc=xyz} と書くと <p abc="xyz"> になる。
 *
 * 記法そのものは djot 標準のスパン（`[内容]{キー=値}`）のままで、
 * `up` というキーの意味づけだけをこの層で行う。パーサには一切手を入れない。
 *
 * - `up=1` … スパンを直接含む要素（<p>, <td>, <li> など）
 * - `up=2` … そのさらに 1 つ外側
 * - `up=0` … スパン自身（`[]{abc=xyz}` と等価。`up` を消すだけ）
 *
 * 段数の数え方は既定では自動生成される <section> を飛ばす。
 * countSections: true で <section> も 1 段として数える。
 *
 * スパンに内容がある場合（`[本文]{up=2 abc=xyz}`）は、属性だけを祖先に移し、
 * 本文はその場に残す（スパン自体は消える）。
 */

import type { Attributes, AstNode, Doc } from "@djot/djot";

export interface AncestorAttributeOptions {
  /** 段数を指定する属性名（既定: "up"） */
  upKey?: string;
  /** 自動生成される <section> を段数に含める（既定: false） */
  countSections?: boolean;
}

export interface AncestorAttributeWarning {
  message: string;
  /** 元テキストの行番号。parse 時に sourcePositions を有効にした場合のみ */
  line?: number;
}

interface Context {
  upKey: string;
  countSections: boolean;
  warnings: AncestorAttributeWarning[];
}

type AnyNode = AstNode & {
  children?: AstNode[];
  attributes?: Attributes;
  autoAttributes?: Attributes;
};

function hasChildren(node: AnyNode): node is AnyNode & { children: AstNode[] } {
  return Array.isArray(node.children);
}

/** HTML 要素を生むノードか（doc は要素を生まない、section は任意） */
function isCountable(node: AnyNode, countSections: boolean): boolean {
  if (node.tag === "doc") return false;
  if (node.tag === "section" && !countSections) return false;
  return true;
}

function isUpSpan(node: AnyNode, upKey: string): boolean {
  return (
    node.tag === "span" &&
    node.attributes !== undefined &&
    Object.prototype.hasOwnProperty.call(node.attributes, upKey)
  );
}

function lineOf(node: AnyNode): number | undefined {
  return node.pos?.start.line;
}

function mergeAttributes(target: AnyNode, incoming: Attributes): void {
  const attributes: Attributes = target.attributes ?? {};
  for (const [key, value] of Object.entries(incoming)) {
    if (key === "class" && attributes["class"] !== undefined) {
      attributes["class"] = `${attributes["class"]} ${value}`;
    } else {
      attributes[key] = value;
      // 自動生成された id と衝突させない（<section> の id など）
      if (target.autoAttributes && key in target.autoAttributes) {
        delete target.autoAttributes[key];
      }
    }
  }
  target.attributes = attributes;
}

/** span から up を除いた属性を返す */
function payloadOf(span: AnyNode, upKey: string): Attributes {
  const payload: Attributes = { ...(span.attributes ?? {}) };
  delete payload[upKey];
  return payload;
}

function applyToAncestor(
  span: AnyNode,
  chain: AnyNode[],
  context: Context,
): boolean {
  const raw = (span.attributes ?? {})[context.upKey] ?? "";
  const depth = Number.parseInt(raw, 10);

  if (!Number.isInteger(depth) || depth < 0) {
    context.warnings.push({
      message: `${context.upKey}="${raw}" は 0 以上の整数ではありません`,
      line: lineOf(span),
    });
    delete (span.attributes as Attributes)[context.upKey];
    return false;
  }

  if (depth === 0) {
    // スパン自身が対象。up を落とすだけでそのまま残す
    delete (span.attributes as Attributes)[context.upKey];
    return false;
  }

  const target = chain[chain.length - depth];
  if (target === undefined) {
    context.warnings.push({
      message: `${context.upKey}=${depth} は文書の深さを超えています（有効な最大値は ${chain.length}）`,
      line: lineOf(span),
    });
    delete (span.attributes as Attributes)[context.upKey];
    return false;
  }

  mergeAttributes(target, payloadOf(span, context.upKey));
  return true;
}

function visit(node: AnyNode, chain: AnyNode[], context: Context): void {
  if (!hasChildren(node)) return;

  const childChain = isCountable(node, context.countSections)
    ? [...chain, node]
    : chain;

  const rebuilt: AstNode[] = [];
  for (const rawChild of node.children) {
    const child = rawChild as AnyNode;

    if (isUpSpan(child, context.upKey)) {
      const consumed = applyToAncestor(child, childChain, context);
      if (consumed) {
        // スパンは消し、内容があればその場に展開する
        for (const grandChild of child.children ?? []) {
          visit(grandChild as AnyNode, childChain, context);
          rebuilt.push(grandChild);
        }
        continue;
      }
    }

    visit(child, childChain, context);
    rebuilt.push(child);
  }

  node.children = rebuilt;
}

/**
 * doc を破壊的に書き換え、`up` 付きスパンの属性を祖先要素へ移す。
 */
export function applyAncestorAttributes(
  doc: Doc,
  options: AncestorAttributeOptions = {},
): AncestorAttributeWarning[] {
  const context: Context = {
    upKey: options.upKey ?? "up",
    countSections: options.countSections ?? false,
    warnings: [],
  };

  visit(doc as AnyNode, [], context);
  for (const footnote of Object.values(doc.footnotes ?? {})) {
    visit(footnote as AnyNode, [], context);
  }

  return context.warnings;
}
