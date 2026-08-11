import { test } from "node:test";
import assert from "node:assert/strict";

import { acceptQuality, parseAccept, selectVariant } from "../dist/index.js";

test("parseAccept: ヘッダが無ければ何でも受け取る", () => {
  assert.deepEqual(parseAccept(undefined), [
    { type: "*", subtype: "*", q: 1, specificity: 0 },
  ]);
  assert.equal(parseAccept("").length, 1);
});

test("parseAccept: q 値と具体度を読む", () => {
  const ranges = parseAccept("text/html;q=0.5, text/*;q=0.8, */*;q=0.1");
  assert.equal(ranges.length, 3);
  assert.deepEqual(
    ranges.map((range) => [range.q, range.specificity]),
    [
      [0.5, 2],
      [0.8, 1],
      [0.1, 0],
    ],
  );
});

test("acceptQuality: 最も具体的な範囲の q を採用する", () => {
  const ranges = parseAccept("text/html;q=0.5, text/*;q=0.8, */*;q=0.1");
  // text/html は完全一致の 0.5 が優先される（text/* の 0.8 ではない）
  assert.equal(acceptQuality("text/html", ranges).q, 0.5);
  assert.equal(acceptQuality("text/turtle", ranges).q, 0.8);
  assert.equal(acceptQuality("image/png", ranges).q, 0.1);
});

test("acceptQuality: q=0 は受け入れない", () => {
  const ranges = parseAccept("*/*, text/html;q=0");
  assert.equal(acceptQuality("text/html", ranges).q, 0);
  assert.equal(acceptQuality("text/turtle", ranges).q, 1);
});

test("selectVariant: q 値が高いものを選ぶ", () => {
  const variants = [
    { mediaType: "text/html", quality: 1, value: "html" },
    { mediaType: "text/turtle", quality: 1, value: "ttl" },
  ];
  const chosen = selectVariant(
    variants,
    parseAccept("text/html;q=0.3, text/turtle;q=0.9"),
  );
  assert.equal(chosen.value, "ttl");
});

test("selectVariant: 同じ q ならサーバ側の quality で決める", () => {
  const variants = [
    { mediaType: "text/plain", quality: 0.2, value: "source" },
    { mediaType: "text/html", quality: 1, value: "html" },
  ];
  assert.equal(selectVariant(variants, parseAccept("*/*")).value, "html");
});

test("selectVariant: 受け入れ可能なものが無ければ undefined", () => {
  const variants = [{ mediaType: "text/html", quality: 1, value: "html" }];
  assert.equal(selectVariant(variants, parseAccept("image/png")), undefined);
});
