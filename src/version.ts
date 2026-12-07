import fs from "node:fs";
import path from "node:path";

export interface VersionInfo {
  version: string;
  buildSha: string | null;
  displayVersion: string;
}

function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), "package.json");
    const raw = fs.readFileSync(pkgPath, "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // fallback below
  }
  return "1.0.0";
}

function readGitShortSha(): string | null {
  const envSha = process.env.BUILD_SHA?.trim();
  if (envSha) {
    return envSha.slice(0, 7);
  }

  try {
    const headPath = path.resolve(process.cwd(), ".git/HEAD");
    if (!fs.existsSync(headPath)) return null;
    const head = fs.readFileSync(headPath, "utf8").trim();
    if (head.startsWith("ref:")) {
      const refRel = head.slice(4).trim();
      const refPath = path.resolve(process.cwd(), ".git", refRel);
      if (fs.existsSync(refPath)) {
        return fs.readFileSync(refPath, "utf8").trim().slice(0, 7) || null;
      }
      const packedPath = path.resolve(process.cwd(), ".git/packed-refs");
      if (fs.existsSync(packedPath)) {
        const lines = fs.readFileSync(packedPath, "utf8").split("\n");
        const match = lines.find((line) => !line.startsWith("#") && line.endsWith(` ${refRel}`));
        if (match) {
          const sha = match.split(" ")[0]?.trim();
          return sha ? sha.slice(0, 7) : null;
        }
      }
      return null;
    }
    return head.slice(0, 7) || null;
  } catch {
    return null;
  }
}

let cachedVersion: VersionInfo | null = null;

export function getVersionInfo(): VersionInfo {
  if (cachedVersion) return cachedVersion;

  const envVersion = process.env.APP_VERSION?.trim();
  const version = envVersion || readPackageVersion();
  const buildSha = readGitShortSha();
  const displayVersion = buildSha ? `v${version} · ${buildSha}` : `v${version}`;

  cachedVersion = { version, buildSha, displayVersion };
  return cachedVersion;
}
