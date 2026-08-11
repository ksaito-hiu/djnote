/** 拡張子と media type の対応。ネゴシエーションの両方向で使う。 */

import { extname } from "node:path";

export const EXTENSION_MEDIA_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".htm": "text/html",
  ".xhtml": "application/xhtml+xml",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".json": "application/json",
  ".jsonld": "application/ld+json",
  ".map": "application/json",
  ".ttl": "text/turtle",
  ".nt": "application/n-triples",
  ".rdf": "application/rdf+xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".dj": "text/plain",
  ".xml": "application/xml",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".wrl": "model/vrml",
};

/** charset を付けるべき media type か */
function needsCharset(mediaType: string): boolean {
  return (
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "application/ld+json" ||
    mediaType === "application/xml" ||
    mediaType === "application/xhtml+xml" ||
    mediaType === "application/n-triples" ||
    mediaType === "application/rdf+xml" ||
    mediaType === "image/svg+xml" ||
    mediaType === "model/gltf+json"
  );
}

/** media type から Content-Type ヘッダの値を作る */
export function contentTypeOf(mediaType: string): string {
  return needsCharset(mediaType) ? `${mediaType}; charset=utf-8` : mediaType;
}

/** 拡張子から media type を引く。未知なら undefined */
export function mediaTypeForExtension(extension: string): string | undefined {
  return EXTENSION_MEDIA_TYPES[extension.toLowerCase()];
}

/** パスから Content-Type を決める。未知の拡張子は octet-stream */
export function contentTypeForPath(path: string): string {
  const mediaType = mediaTypeForExtension(extname(path));
  return mediaType === undefined
    ? "application/octet-stream"
    : contentTypeOf(mediaType);
}
