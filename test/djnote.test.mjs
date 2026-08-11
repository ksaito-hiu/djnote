import { test } from "node:test";
import assert from "node:assert/strict";

import {
  extractMetadata,
  preprocess,
  renderBody,
  renderDocument,
} from "../dist/index.js";

test("メタデータ: folding と正規化", () => {
  const { meta, body, consumedLines } = extractMetadata(
    "Title: メモ\nKey Words: a,\n  b\n\n本文\n",
  );
  assert.equal(meta.title, "メモ");
  assert.equal(meta.keywords, "a, b");
  assert.equal(consumedLines, 4);
  // 行番号が保たれている
  assert.equal(body.split("\n")[4], "本文");
});

test("メタデータ: コロンを含む本文を誤検出しない", () => {
  const src = "注意: これは本文であってメタデータではない\n\n続き\n";
  const { meta, consumedLines } = extractMetadata(src);
  assert.deepEqual(meta, {});
  assert.equal(consumedLines, 0);
});

test("メタデータ: 空行始まりの文書", () => {
  const { meta, body } = extractMetadata("\nTitle: x\n");
  assert.deepEqual(meta, {});
  assert.equal(body, "\nTitle: x\n");
});

test("setext: h1 / h2 に変換し行数を保つ", () => {
  const { text, insertedLines } = preprocess("見出し\n=====\n\n本文\n");
  assert.equal(text, "# 見出し\n\n\n本文\n");
  assert.equal(insertedLines, 0);
});

test("setext: コードフェンスの中は変換しない", () => {
  const { text } = preprocess("```\nfoo\n====\n```\n");
  assert.ok(text.includes("foo\n====\n"));
});

test("setext: 段落直後の ---- は h2（従来の解釈を保つ）", () => {
  const { html } = renderBody("段落\n--------\n");
  assert.ok(html.includes("<h2>段落</h2>"));
});

test("入れ子リスト: 空行を補って 3 段にする", () => {
  const { html } = renderBody("* a\n  + b\n    - c\n");
  assert.equal(html.match(/<ul>/g).length, 3);
});

test("入れ子リスト: --no-fix 相当では警告を出す", () => {
  const { warnings } = preprocess("* a\n  + b\n", { fixNestedLists: false });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].line, 2);
});

test("up=1: 直接含む要素に属性が付き、スパンは消える", () => {
  const { html } = renderBody("段落 []{up=1 class=lead}\n");
  assert.ok(html.includes('<p class="lead">'));
  assert.ok(!html.includes("<span"));
});

test("up=3: セルから table まで さかのぼる", () => {
  const { html } = renderBody("| a []{up=3 id=t1} | b |\n|---|---|\n| 1 | 2 |\n");
  assert.ok(html.includes('<table id="t1">'));
});

test("up=0: スパン自身（up を落とすだけ）", () => {
  const { html } = renderBody("[語]{up=0 class=term}\n");
  assert.ok(html.includes('<span class="term">語</span>'));
});

test("内容つきスパンは本文を残して属性だけ移す", () => {
  const { html } = renderBody("前 [中身]{up=1 class=x} 後\n");
  assert.ok(html.includes('<p class="x">'));
  assert.ok(html.includes("中身"));
  assert.ok(!html.includes("<span"));
});

test("countSections: section を段数に含める", () => {
  const src = "# 見出し\n\n段落 []{up=2 class=chap}\n";
  // section を飛ばすと <p> より外は無いので 2 段目が存在せず警告になる
  const without = renderBody(src);
  assert.equal(without.warnings.length, 1);
  // 属性は捨てずスパンに残る（黙って消えないようにするため）
  assert.ok(without.html.includes('<span class="chap">'));

  const withSections = renderBody(src, { countSections: true });
  assert.ok(withSections.html.includes('<section id="見出し" class="chap">'));
});

test("深さ超過は警告して属性を捨てない（スパンは残る）", () => {
  const { warnings } = renderBody("段落 []{up=9 x=y}\n");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /深さを超えて/);
});

test("renderBody は body 断片のみ、renderDocument は完全な HTML", () => {
  const src = "Title: T\n\n本文\n";
  assert.ok(!renderBody(src).html.includes("<html"));
  const doc = renderDocument(src);
  assert.ok(doc.html.startsWith("<!DOCTYPE html>"));
  assert.ok(doc.html.includes("<title>T</title>"));
});

test("数式が無ければ MathJax を読み込まない", () => {
  assert.ok(!renderDocument("本文\n").html.includes("mathjax"));
  assert.ok(renderDocument("$`x`\n").html.includes("mathjax"));
});

test("出力に位置情報が漏れない", () => {
  assert.ok(!renderBody("# H\n\n本文\n").html.includes("data-startpos"));
});

test("javascript キー: カンマ区切りで <script> になる", () => {
  const { html } = renderDocument("Javascript: a.js, b.js\n\n本文\n");
  assert.ok(html.includes('<script src="a.js" defer></script>'));
  assert.ok(html.includes('<script src="b.js" defer></script>'));
  // <meta name="javascript"> は出さない
  assert.ok(!html.includes('name="javascript"'));
});

test("javascript キー: defer を外せる", () => {
  const { html } = renderDocument("Javascript: a.js\n\n本文\n", { defer: false });
  assert.ok(html.includes('<script src="a.js"></script>'));
});

test("turtle キー: 改行とインデントを保って埋め込む", () => {
  const src = [
    "Turtle: @prefix ed: <http://example.org/ed#> .",
    "  <> a ed:Lecture ;",
    "     ed:code \"IT101\" .",
    "",
    "本文",
  ].join("\n");
  const { meta, html } = renderDocument(src);
  assert.equal(
    meta.turtle,
    '@prefix ed: <http://example.org/ed#> .\n<> a ed:Lecture ;\n   ed:code "IT101" .',
  );
  assert.ok(html.includes('<script type="text/turtle">'));
  // 引用符が djot のスマート引用符にならない
  assert.ok(html.includes('ed:code "IT101" .'));
});

test("turtle キー: 埋め込みを無効にできる", () => {
  const { html } = renderDocument("Turtle: <> a ed:X .\n\n本文\n", {
    embedTurtle: false,
  });
  assert.ok(!html.includes("text/turtle"));
});
