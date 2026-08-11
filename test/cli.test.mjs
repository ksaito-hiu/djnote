import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, readFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

async function workspace() {
  const directory = await mkdtemp(join(tmpdir(), "djnote-cli-"));
  await writeFile(join(directory, "note.dj"), "Title: T\n\n見出し\n======\n");
  return directory;
}

/** 終了コードと stderr を取り出す */
async function djnote(args, cwd) {
  try {
    const { stdout, stderr } = await run("node", [CLI, ...args], { cwd });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

test("-o が無いときは隣に .html を作る", async () => {
  const cwd = await workspace();
  const result = await djnote(["note.dj"], cwd);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "");

  const html = await readFile(join(cwd, "note.html"), "utf8");
  assert.ok(html.includes("<title>T</title>"));
});

test("出力先が既にあれば警告して停止する", async () => {
  const cwd = await workspace();
  await writeFile(join(cwd, "note.html"), "先客");

  const result = await djnote(["note.dj"], cwd);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /既に存在します/);
  assert.equal(await readFile(join(cwd, "note.html"), "utf8"), "先客");
});

test("--overwrite なら警告なしで上書きする", async () => {
  const cwd = await workspace();
  await writeFile(join(cwd, "note.html"), "先客");

  const result = await djnote(["--overwrite", "note.dj"], cwd);
  assert.equal(result.code, 0);
  assert.doesNotMatch(result.stderr, /既に存在します/);
  assert.ok((await readFile(join(cwd, "note.html"), "utf8")).includes("<title>T</title>"));
});

test("--stdout なら標準出力に書きファイルは作らない", async () => {
  const cwd = await workspace();
  const result = await djnote(["--stdout", "note.dj"], cwd);
  assert.equal(result.code, 0);
  assert.ok(result.stdout.startsWith("<!DOCTYPE html>"));
  await assert.rejects(() => access(join(cwd, "note.html")));
});

test("--emit-djot は入力を自分で上書きしない", async () => {
  const cwd = await workspace();
  const result = await djnote(["--emit-djot", "note.dj"], cwd);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /入力ファイルと同じ/);
});

test("-o は既存ファイルでも黙って上書きする", async () => {
  const cwd = await workspace();
  await writeFile(join(cwd, "out.html"), "先客");
  const result = await djnote(["-o", "out.html", "note.dj"], cwd);
  assert.equal(result.code, 0);
  assert.ok((await readFile(join(cwd, "out.html"), "utf8")).includes("<title>T</title>"));
});
