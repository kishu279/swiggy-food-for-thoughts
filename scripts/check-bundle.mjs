import { readdirSync, statSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";

const MAX_GZIP_BYTES = 250 * 1024;
const distAssetsDir = resolve(process.cwd(), "dist/assets");

const files = readdirSync(distAssetsDir)
  .filter((name) => name.endsWith(".js"))
  .sort();

if (files.length === 0) {
  console.error(`No built JS chunks found in ${distAssetsDir}`);
  process.exit(1);
}

let totalRaw = 0;
let totalGzip = 0;

console.log("Web JS bundle report:");
for (const file of files) {
  const fullPath = resolve(distAssetsDir, file);
  const rawBytes = statSync(fullPath).size;
  const gzipBytes = gzipSync(readFileSync(fullPath), { level: 9 }).length;
  totalRaw += rawBytes;
  totalGzip += gzipBytes;
  console.log(
    `  ${file}: ${(rawBytes / 1024).toFixed(2)} kB raw | ${(gzipBytes / 1024).toFixed(2)} kB gzip`,
  );
}

console.log(
  `Total JS: ${(totalRaw / 1024).toFixed(2)} kB raw | ${(totalGzip / 1024).toFixed(2)} kB gzip (budget: ${(MAX_GZIP_BYTES / 1024).toFixed(2)} kB)`,
);

if (totalGzip > MAX_GZIP_BYTES) {
  console.error(
    `Bundle gzip budget exceeded: ${totalGzip} > ${MAX_GZIP_BYTES}`,
  );
  process.exit(1);
}
