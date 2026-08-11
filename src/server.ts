/**
 * 簡易 Web サーバ。
 *
 * 作業ディレクトリのファイルを普通に配信し、要求されたリソースの実体が
 * 無いときは、それを生成できる元ファイル（例: abc.html に対する abc.dj）
 * を探して変換した結果を返す。生成結果はディスクに書かない。
 *
 * 拡張子の無い URL（/metadata など）は Accept ヘッダによるコンテント
 * ネゴシエーションで表現を選ぶ。実ファイルと生成物の両方が候補になる。
 */

import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";

import { defaultGenerators, generatorsForExtension } from "./generators.js";
import type { Generator } from "./generators.js";
import { contentTypeForPath, contentTypeOf, mediaTypeForExtension } from "./mime.js";
import { parseAccept, selectVariant } from "./negotiate.js";
import type { Variant } from "./negotiate.js";
import type { DocumentOptions } from "./render.js";

/**
 * 既定の待ち受けポート。
 * ブラウザが遮断するポート（6000 など）を避け、かつ他の開発サーバと
 * ぶつかりにくいものを選んでいる。
 */
export const DEFAULT_PORT = 4000;

export interface ServerOptions {
  /** 配信するディレクトリ（既定: process.cwd()） */
  root?: string;
  /** 待ち受けポート（既定: DEFAULT_PORT = 4000） */
  port?: number;
  /** 待ち受けアドレス（既定: 127.0.0.1） */
  host?: string;
  /** 使用する Generator（既定: defaultGenerators） */
  generators?: readonly Generator[];
  /** 生成時に渡す変換オプション */
  options?: DocumentOptions;
  /**
   * クライアントがワイルドカードしか指定しなかったときの優先順位。
   * 前にあるものほど優先される（既定: DEFAULT_PREFERENCE）。
   */
  preference?: readonly string[];
  /** アクセスログの出力先。省略時は何も出さない */
  log?: (message: string) => void;
}

/**
 * Accept が具体的でないときの既定の優先順位。
 * 主なクライアントはブラウザなので HTML を先頭に置く。
 */
export const DEFAULT_PREFERENCE: readonly string[] = [
  "text/html",
  "application/xhtml+xml",
  "text/turtle",
  "application/ld+json",
  "application/json",
  "application/rdf+xml",
  "text/markdown",
  "text/plain",
];

/**
 * Generator の入力になっている拡張子（.dj など）の実ファイルに与える優先度。
 * 生成元は「入力」であって既定の表現ではないので、明示的に要求された
 * ときだけ選ばれるように低くしておく。
 */
const SOURCE_QUALITY = 0.2;

export interface RunningServer {
  server: Server;
  port: number;
  host: string;
  root: string;
  close(): Promise<void>;
}

/** 拡張子の無い URL に対して見つかった表現 */
export type Representation =
  | { kind: "file"; path: string; mediaType: string }
  | {
      kind: "generated";
      generator: Generator;
      sourcePath: string;
      targetPath: string;
      mediaType: string;
    };

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** URL のパス部分を root 配下の絶対パスに変換する。外に出る場合は undefined */
export function resolveRequestPath(
  root: string,
  requestUrl: string,
): { path: string; isDirectoryRequest: boolean } | undefined {
  const withoutQuery = (requestUrl.split("?")[0] ?? "").split("#")[0] ?? "";

  let decoded: string;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    return undefined;
  }
  if (decoded.includes("\0")) return undefined;

  const isDirectoryRequest = decoded.endsWith("/");
  const relative = decoded.replace(/^\/+/, "");
  const resolved = resolve(root, relative);

  if (resolved !== root && !resolved.startsWith(root + sep)) return undefined;

  return { path: resolved, isDirectoryRequest };
}

/**
 * 拡張子つきのパスに対して、使える Generator と元ファイルを探す。
 * 見つからなければ undefined。
 */
export async function findGeneration(
  targetPath: string,
  generators: readonly Generator[],
): Promise<{ generator: Generator; sourcePath: string } | undefined> {
  const extension = extname(targetPath);
  if (extension === "") return undefined;

  const base = targetPath.slice(0, targetPath.length - extension.length);
  for (const generator of generatorsForExtension(generators, extension)) {
    const sourcePath = base + generator.source;
    if (await fileExists(sourcePath)) return { generator, sourcePath };
  }
  return undefined;
}

/**
 * 拡張子の無いパス（例: /work/metadata）に対する表現をすべて集める。
 *
 * - 実ファイル metadata.ttl, metadata.html, ...
 * - Generator が metadata.dj などから生成できるもの
 *
 * 同じ media type に実ファイルと生成物の両方があるときは実ファイルを優先する。
 */
export async function findRepresentations(
  basePath: string,
  generators: readonly Generator[],
): Promise<Representation[]> {
  const directory = dirname(basePath);
  const stem = basename(basePath);
  const found: Representation[] = [];
  const seen = new Set<string>();

  let entries: string[] = [];
  try {
    entries = await readdir(directory);
  } catch {
    return [];
  }

  // 1. 実ファイル
  for (const entry of entries.sort()) {
    const extension = extname(entry);
    if (extension === "" || basename(entry, extension) !== stem) continue;

    const mediaType = mediaTypeForExtension(extension);
    if (mediaType === undefined) continue;

    const path = join(directory, entry);
    if (!(await fileExists(path))) continue;
    if (seen.has(mediaType)) continue;

    seen.add(mediaType);
    found.push({ kind: "file", path, mediaType });
  }

  // 2. 生成できるもの
  for (const generator of generators) {
    if (seen.has(generator.mediaType)) continue;

    const sourcePath = basePath + generator.source;
    if (!(await fileExists(sourcePath))) continue;

    seen.add(generator.mediaType);
    found.push({
      kind: "generated",
      generator,
      sourcePath,
      targetPath: basePath + generator.extension,
      mediaType: generator.mediaType,
    });
  }

  return found;
}

function variantsOf(
  representations: Representation[],
  generators: readonly Generator[],
  preference: readonly string[],
): Variant<Representation>[] {
  const sourceExtensions = new Set(
    generators.map((generator) => generator.source.toLowerCase()),
  );
  const rank = (mediaType: string): number => {
    const index = preference.indexOf(mediaType);
    return index === -1 ? preference.length : index;
  };

  return representations
    .map((representation) => ({
      mediaType: representation.mediaType,
      quality:
        representation.kind === "generated"
          ? (representation.generator.quality ?? 1)
          : sourceExtensions.has(extname(representation.path).toLowerCase())
            ? SOURCE_QUALITY
            : 1,
      value: representation,
    }))
    // 同じ q 値・同じ quality のときは前にあるものが勝つ
    .sort((a, b) => b.quality - a.quality || rank(a.mediaType) - rank(b.mediaType));
}

interface SendOptions {
  status: number;
  contentType: string;
  body: string | Buffer;
  headOnly: boolean;
  extraHeaders?: Record<string, string>;
}

function send(response: ServerResponse, options: SendOptions): void {
  const payload =
    typeof options.body === "string"
      ? Buffer.from(options.body, "utf8")
      : options.body;

  response.writeHead(options.status, {
    "content-type": options.contentType,
    "content-length": payload.byteLength,
    // 編集しながら見る用途なのでキャッシュしない
    "cache-control": "no-store",
    ...options.extraHeaders,
  });

  // HEAD は本文を送らない
  response.end(options.headOnly ? undefined : payload);
}

/** URL から見た相対パスに戻す（Content-Location 用） */
function locationOf(root: string, path: string): string {
  const relative = path.slice(root.length).split(sep).join("/");
  return relative.startsWith("/") ? relative : `/${relative}`;
}

export function createNoteServer(options: ServerOptions = {}): Server {
  const root = resolve(options.root ?? process.cwd());
  const generators = options.generators ?? defaultGenerators;
  const documentOptions = options.options ?? {};
  const preference = options.preference ?? DEFAULT_PREFERENCE;
  const log = options.log;

  const runGenerator = async (
    generator: Generator,
    sourcePath: string,
    targetPath: string,
  ): Promise<string | Buffer> =>
    generator.build({
      targetPath,
      sourcePath,
      mediaType: generator.mediaType,
      options: documentOptions,
      warn: (message) => log?.(`warn ${sourcePath}: ${message}`),
    });

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const url = request.url ?? "/";
    const headOnly = request.method === "HEAD";

    if (request.method !== "GET" && !headOnly) {
      send(response, {
        status: 405,
        contentType: "text/plain; charset=utf-8",
        body: "405 Method Not Allowed\n",
        headOnly: false,
        extraHeaders: { allow: "GET, HEAD" },
      });
      return;
    }

    const target = resolveRequestPath(root, url);
    if (target === undefined) {
      log?.(`403 ${url}`);
      send(response, {
        status: 403,
        contentType: "text/plain; charset=utf-8",
        body: "403 Forbidden\n",
        headOnly,
      });
      return;
    }

    let path = target.path;

    // ディレクトリなら index を対象にする（拡張子なしなのでネゴシエーション対象）
    if (target.isDirectoryRequest || (await directoryExists(path))) {
      path = join(path, "index");
    }

    const ranges = parseAccept(request.headers.accept);

    // --- 1. 拡張子つきの要求 ---------------------------------------------
    // URL で表現が名指しされているので、ネゴシエーションはしない
    if (extname(path) !== "") {
      if (await fileExists(path)) {
        log?.(`200 ${url}`);
        send(response, {
          status: 200,
          contentType: contentTypeForPath(path),
          body: await readFile(path),
          headOnly,
        });
        return;
      }

      const generation = await findGeneration(path, generators);
      if (generation !== undefined) {
        const { generator, sourcePath } = generation;
        const body = await runGenerator(generator, sourcePath, path);
        log?.(`200 ${url} (${generator.name})`);
        send(response, {
          status: 200,
          contentType: contentTypeOf(generator.mediaType),
          body,
          headOnly,
        });
        return;
      }

      log?.(`404 ${url}`);
      send(response, {
        status: 404,
        contentType: "text/plain; charset=utf-8",
        body: "404 Not Found\n",
        headOnly,
      });
      return;
    }

    // --- 2. 拡張子なしの要求 — Accept で表現を選ぶ -------------------------
    const representations = await findRepresentations(path, generators);

    if (representations.length === 0) {
      log?.(`404 ${url}`);
      send(response, {
        status: 404,
        contentType: "text/plain; charset=utf-8",
        body: "404 Not Found\n",
        headOnly,
      });
      return;
    }

    const selected = selectVariant(
      variantsOf(representations, generators, preference),
      ranges,
    );

    if (selected === undefined) {
      const available = representations
        .map((representation) => representation.mediaType)
        .join("\n");
      log?.(`406 ${url} (accept: ${request.headers.accept ?? ""})`);
      send(response, {
        status: 406,
        contentType: "text/plain; charset=utf-8",
        body: `406 Not Acceptable\n\n利用できる表現:\n${available}\n`,
        headOnly,
        extraHeaders: { vary: "Accept" },
      });
      return;
    }

    const representation = selected.value;
    const extraHeaders = {
      vary: "Accept",
      "content-location": locationOf(
        root,
        representation.kind === "file"
          ? representation.path
          : representation.targetPath,
      ),
    };

    if (representation.kind === "file") {
      log?.(`200 ${url} → ${basename(representation.path)}`);
      send(response, {
        status: 200,
        contentType: contentTypeOf(representation.mediaType),
        body: await readFile(representation.path),
        headOnly,
        extraHeaders,
      });
      return;
    }

    const body = await runGenerator(
      representation.generator,
      representation.sourcePath,
      representation.targetPath,
    );
    log?.(`200 ${url} → ${basename(representation.targetPath)} (${representation.generator.name})`);
    send(response, {
      status: 200,
      contentType: contentTypeOf(representation.mediaType),
      body,
      headOnly,
      extraHeaders,
    });
  };

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const message = (error as Error).message;
      log?.(`500 ${request.url ?? ""}: ${message}`);
      if (!response.headersSent) {
        send(response, {
          status: 500,
          contentType: "text/plain; charset=utf-8",
          body: `500 Internal Server Error\n\n${message}\n`,
          headOnly: request.method === "HEAD",
        });
      } else {
        response.end();
      }
    });
  });
}

export function startNoteServer(
  options: ServerOptions = {},
): Promise<RunningServer> {
  const root = resolve(options.root ?? process.cwd());
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? DEFAULT_PORT;
  const server = createNoteServer({ ...options, root });

  return new Promise((fulfil, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      const address = server.address();
      const actualPort =
        address !== null && typeof address === "object" ? address.port : port;
      fulfil({
        server,
        port: actualPort,
        host,
        root,
        close: () =>
          new Promise<void>((done, fail) =>
            server.close((error) => (error ? fail(error) : done())),
          ),
      });
    });
  });
}
