/**
 * tsc は出力ファイルに実行ビットを立てないので、CLI に付ける。
 * これが無いと `npx djnote` が "Permission denied" になる。
 */
import { chmod } from "node:fs/promises";

const cli = new URL("../dist/cli.js", import.meta.url);
await chmod(cli, 0o755);
