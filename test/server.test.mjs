import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  defaultGenerators,
  findGeneration,
  findRepresentations,
  resolveRequestPath,
  startNoteServer,
} from "../dist/index.js";

const root = await mkdtemp(join(tmpdir(), "djnote-"));
await mkdir(join(root, "sub"), { recursive: true });
await writeFile(join(root, "index.dj"), "Title: 索引\n\nトップ\n======\n");
await writeFile(join(root, "abc.dj"), "Title: ABC\n\n本文 []{up=1 class=lead}\n");
await writeFile(join(root, "style.css"), "body { color: red; }");
await writeFile(join(root, "sub", "index.dj"), "Title: サブ\n\nサブ\n====\n");
await writeFile(join(root, "metadata.dj"), "Title: メタ\n\n説明\n====\n");
await writeFile(
  join(root, "metadata.ttl"),
  "@prefix ed: <http://example.org/ed#> .\n<> a ed:Dataset .\n",
);

const running = await startNoteServer({ root, port: 0 });
const base = `http://${running.host}:${running.port}`;
after(() => running.close());

test("既存ファイルはそのまま配信する", async () => {
  const response = await fetch(`${base}/style.css`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/css/);
  assert.equal(await response.text(), "body { color: red; }");
});

test("無いファイルは .dj から生成する", async () => {
  const response = await fetch(`${base}/abc.html`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const body = await response.text();
  assert.ok(body.includes("<title>ABC</title>"));
  assert.ok(body.includes('<p class="lead">'));
});

test("ディレクトリは index.html を生成して返す", async () => {
  const top = await (await fetch(`${base}/`)).text();
  assert.ok(top.includes("<title>索引</title>"));
  const sub = await (await fetch(`${base}/sub/`)).text();
  assert.ok(sub.includes("<title>サブ</title>"));
});

test("生成できないものは 404", async () => {
  assert.equal((await fetch(`${base}/missing.html`)).status, 404);
  assert.equal((await fetch(`${base}/missing.png`)).status, 404);
});

test("生成結果はディスクに書かない", async () => {
  await fetch(`${base}/abc.html`);
  const { access } = await import("node:fs/promises");
  await assert.rejects(() => access(join(root, "abc.html")));
});

test("root の外へは出さない", () => {
  assert.equal(resolveRequestPath("/srv/www", "/../etc/passwd"), undefined);
  assert.equal(
    resolveRequestPath("/srv/www", "/%2e%2e/%2e%2e/etc/passwd"),
    undefined,
  );
  assert.ok(resolveRequestPath("/srv/www", "/a/b.html"));
});

test("GET / HEAD 以外は 405", async () => {
  const response = await fetch(`${base}/abc.html`, { method: "POST" });
  assert.equal(response.status, 405);
});

test("findGeneration は元ファイルがあるときだけ返す", async () => {
  const found = await findGeneration(join(root, "abc.html"), defaultGenerators);
  assert.equal(found?.sourcePath, join(root, "abc.dj"));

  const missing = await findGeneration(join(root, "zzz.html"), defaultGenerators);
  assert.equal(missing, undefined);

  const unknown = await findGeneration(join(root, "abc.png"), defaultGenerators);
  assert.equal(unknown, undefined);
});

/** Accept を指定して取得する小さなヘルパ */
const get = (path, accept) =>
  fetch(`${base}${path}`, accept === undefined ? {} : { headers: { accept } });

test("拡張子なし: Accept で表現を選ぶ", async () => {
  const turtle = await get("/metadata", "text/turtle");
  assert.equal(turtle.status, 200);
  assert.match(turtle.headers.get("content-type"), /text\/turtle/);
  assert.equal(turtle.headers.get("content-location"), "/metadata.ttl");
  assert.ok((await turtle.text()).includes("ed:Dataset"));

  const html = await get("/metadata", "text/html");
  assert.equal(html.status, 200);
  assert.match(html.headers.get("content-type"), /text\/html/);
  assert.equal(html.headers.get("content-location"), "/metadata.html");
});

test("拡張子なし: q 値の高い方を選ぶ", async () => {
  const response = await get("/metadata", "text/html;q=0.5,text/turtle;q=0.9");
  assert.equal(response.headers.get("content-location"), "/metadata.ttl");
});

test("拡張子なし: ワイルドカードなら生成元(.dj)ではなく html を返す", async () => {
  const response = await get("/metadata", "*/*");
  assert.equal(response.headers.get("content-location"), "/metadata.html");
  // 明示的に text/plain を求めたときだけ元ファイルが出る
  const plain = await get("/metadata", "text/plain");
  assert.equal(plain.headers.get("content-location"), "/metadata.dj");
});

test("拡張子なし: ネゴシエーションした応答には Vary: Accept が付く", async () => {
  const response = await get("/metadata", "text/html");
  assert.equal(response.headers.get("vary"), "Accept");
});

test("拡張子なし: 受け入れ可能な表現が無ければ 406", async () => {
  const response = await get("/metadata", "image/png");
  assert.equal(response.status, 406);
  assert.ok((await response.text()).includes("text/turtle"));
});

test("拡張子つきの要求は Accept より URL が優先される", async () => {
  const response = await get("/abc.html", "text/turtle");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
});

test("findRepresentations: 実ファイルと生成物の両方を集める", async () => {
  const found = await findRepresentations(join(root, "metadata"), defaultGenerators);
  const types = found.map((representation) => representation.mediaType).sort();
  assert.deepEqual(types, ["text/html", "text/plain", "text/turtle"]);
  assert.equal(
    found.find((representation) => representation.mediaType === "text/html").kind,
    "generated",
  );
});

test("HEAD は本文を返さない", async () => {
  const response = await fetch(`${base}/abc.html`, { method: "HEAD" });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
  assert.ok(Number(response.headers.get("content-length")) > 0);
});
