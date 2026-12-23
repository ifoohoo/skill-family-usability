import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const IGNORED_DIRS = new Set([".git", "node_modules", ".runs", ".evidence", ".artifacts"]);

export function sha256Hex(input) {
  const hash = createHash("sha256");
  hash.update(typeof input === "string" ? Buffer.from(input, "utf8") : input);
  return hash.digest("hex");
}

export function sha256Prefixed(input) {
  return `sha256:${sha256Hex(input)}`;
}

export function hashFileHex(filePath) {
  return sha256Hex(readFileSync(filePath));
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function globSegmentToRegExp(segment) {
  let out = "^";
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else if ("\\^$+?.()|[]{}".includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  out += "$";
  return new RegExp(out);
}

function matchSegments(patternSegments, pIdx, pathSegments, sIdx) {
  if (pIdx === patternSegments.length && sIdx === pathSegments.length) return true;
  if (pIdx === patternSegments.length) return false;
  const seg = patternSegments[pIdx];
  if (seg === "**") {
    if (matchSegments(patternSegments, pIdx + 1, pathSegments, sIdx)) return true;
    if (sIdx < pathSegments.length) {
      return matchSegments(patternSegments, pIdx, pathSegments, sIdx + 1);
    }
    return false;
  }
  if (sIdx >= pathSegments.length) return false;
  if (!globSegmentToRegExp(seg).test(pathSegments[sIdx])) return false;
  return matchSegments(patternSegments, pIdx + 1, pathSegments, sIdx + 1);
}

export function matchGlob(pattern, relPosixPath) {
  const normPattern = toPosix(String(pattern)).replace(/^\.\//, "");
  const normPath = toPosix(String(relPosixPath)).replace(/^\.\//, "");
  const patternSegments = normPattern.split("/").filter(Boolean);
  const pathSegments = normPath.split("/").filter(Boolean);
  return matchSegments(patternSegments, 0, pathSegments, 0);
}

export function listFilesRecursive(rootDir) {
  if (!existsSync(rootDir)) return [];
  const results = [];
  function walk(absDir, relBase) {
    const entries = readdirSync(absDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const rel = relBase === "" ? entry.name : `${relBase}/${entry.name}`;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(abs, rel);
      } else if (entry.isFile()) {
        results.push({ rel, abs });
      }
    }
  }
  walk(rootDir, "");
  return results;
}

export function computeDirectoryDigest(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return null;
  const st = statSync(dirPath);
  if (!st.isDirectory()) return null;
  const files = listFilesRecursive(dirPath);
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.rel);
    hash.update("\0");
    hash.update(hashFileHex(file.abs));
    hash.update("\n");
  }
  return `sha256:${hash.digest("hex")}`;
}

export function computeInputsDigest({ projectRoot, targetConfig, journeyObject, personaText }) {
  const globs = Array.isArray(targetConfig?.generatorGlobs) ? targetConfig.generatorGlobs : [];
  const allFiles = globs.length > 0 ? listFilesRecursive(projectRoot) : [];
  const matched = allFiles
    .filter((file) => globs.some((pattern) => matchGlob(pattern, file.rel)))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const hash = createHash("sha256");
  hash.update("generatorGlobs:\n");
  for (const file of matched) {
    hash.update(`${file.rel}:${hashFileHex(file.abs)}\n`);
  }
  hash.update("targetConfig:\n");
  hash.update(canonicalJson(targetConfig));
  hash.update("\njourney:\n");
  hash.update(canonicalJson(journeyObject));
  hash.update("\npersona:\n");
  hash.update(String(personaText ?? ""));
  return `sha256:${hash.digest("hex")}`;
}

export function computeJourneyDigest(journeyCore) {
  return sha256Prefixed(canonicalJson(journeyCore));
}
