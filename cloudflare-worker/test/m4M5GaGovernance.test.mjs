// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { checkD1Migrations } from "../../scripts/check-d1-migrations.mjs";
import { verifyD1BackupSql } from "../../scripts/verify-d1-backup.mjs";
import { parseMapLinksSync } from "../../src/services/import/geoImportService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../..");

describe("M4 & M5 GA Architecture, Governance & Parser Safety", () => {
  it("D1 migration sequence governance passes (0007+ unique monotonic prefixes)", () => {
    const res = checkD1Migrations();
    expect(res.ok).toBe(true);
    expect(res.count).toBeGreaterThanOrEqual(9);
  });

  it("package.json keeps Node-only googleapis out of frontend production dependencies", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
    expect(pkg.dependencies.googleapis).toBeUndefined();
    expect(pkg.devDependencies.googleapis).toBeTruthy();
  });

  it("tsconfig.json and src/types/trip.ts exist for progressive TypeScript foundation", () => {
    const tsconfig = JSON.parse(fs.readFileSync(path.join(rootDir, "tsconfig.json"), "utf8"));
    expect(tsconfig.compilerOptions.strict).toBe(true);
    expect(fs.existsSync(path.join(rootDir, "src/types/trip.ts"))).toBe(true);
  });

  it("geoImportService handles malformed percent-encoding (%) without throwing URIError", () => {
    const malformed = "https://www.google.com/maps/place/100%25+Coffee+%ZZ/@35.6595,139.7005,17z";
    const results = parseMapLinksSync(malformed);
    expect(Array.isArray(results)).toBe(true);
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].lat).toBeCloseTo(35.6595, 3);
  });

  it("all GitHub Actions workflows use Node 24 actions (no legacy checkout/setup-node/cache @v4) and consistent R2 var", () => {
    const wfDir = path.join(rootDir, ".github/workflows");
    const files = fs.readdirSync(wfDir).filter((f) => f.endsWith(".yml"));
    for (const file of files) {
      const content = fs.readFileSync(path.join(wfDir, file), "utf8");
      expect(content, `${file} uses outdated actions/checkout@v4`).not.toContain("actions/checkout@v4");
      expect(content, `${file} uses outdated actions/setup-node@v4`).not.toContain("actions/setup-node@v4");
      expect(content, `${file} uses outdated actions/cache@v4`).not.toContain("actions/cache@v4");
    }
    const backupWf = fs.readFileSync(path.join(wfDir, "d1-weekly-backup.yml"), "utf8");
    expect(backupWf).toContain("vars.TRIPS_R2_BUCKET_NAME");
    expect(backupWf).not.toContain("vars.R2_MEDIA_BUCKET");
  });

  it("verifyD1BackupSql rejects empty SQL or zero-table snapshots", () => {
    expect(() => verifyD1BackupSql("")).toThrow(/empty/i);
    expect(() => verifyD1BackupSql("-- only comment")).toThrow(/0 tables/i);
  });
});
