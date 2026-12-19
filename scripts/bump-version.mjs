import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const version = (process.argv[2] ?? "").replace(/^v/, "");

const versionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

if (!versionPattern.test(version)) {
  console.error("Usage: npm run version:bump -- <version>");
  console.error("Example: npm run version:bump -- 0.1.0");
  process.exit(1);
}

const pendingUpdates = [];

function indentOf(text) {
  const match = text.match(/\n( +)"/);
  return match ? match[1].length : 2;
}

function newlineOf(text) {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function stageJson(relativePath, update) {
  const path = join(root, relativePath);
  const raw = readFileSync(path, "utf8");
  const data = JSON.parse(raw);
  const before = JSON.stringify(data);
  update(data);
  if (JSON.stringify(data) === before) {
    pendingUpdates.push({ relativePath, path, raw, updated: raw });
    return;
  }
  const newline = newlineOf(raw);
  const trailingNewline = raw.endsWith("\n") ? newline : "";
  const serialized = JSON.stringify(data, null, indentOf(raw)).replace(/\n/g, newline);
  pendingUpdates.push({ relativePath, path, raw, updated: `${serialized}${trailingNewline}` });
}

function stageRegex(relativePath, pattern, replacement) {
  const path = join(root, relativePath);
  const raw = readFileSync(path, "utf8");
  if (!pattern.test(raw)) {
    throw new Error(`Could not update the version in ${relativePath}`);
  }
  pendingUpdates.push({ relativePath, path, raw, updated: raw.replace(pattern, replacement) });
}

stageJson("package.json", (data) => {
  data.version = version;
});

stageJson("client/package.json", (data) => {
  data.version = version;
});

stageJson("client/package-lock.json", (data) => {
  data.version = version;
  if (data.packages?.[""]) {
    data.packages[""].version = version;
  }
});

stageJson("client/tauri/tauri.conf.json", (data) => {
  data.version = version;
});

stageJson("client/tauri/tauri.conf.cachyos.json", (data) => {
  data.version = version;
});

stageRegex(
  "client/tauri/Cargo.toml",
  /(\[package\][\s\S]*?\r?\nversion\s*=\s*")[^"]+(")/,
  `$1${version}$2`,
);

stageRegex(
  "client/tauri/Cargo.lock",
  /(\[\[package\]\]\r?\nname = "roguecord-client"\r?\nversion = ")[^"]+(")/,
  `$1${version}$2`,
);

for (const { relativePath, path, raw, updated } of pendingUpdates) {
  if (updated !== raw) {
    writeFileSync(path, updated);
  }
  console.log(`updated ${relativePath}`);
}

console.log(`\nRoguecord version bumped to ${version}.`);
console.log("Commit and push to main to trigger the release workflow.");
