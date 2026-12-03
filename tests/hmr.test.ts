import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import plugin from "../src/index";
import * as projectModule from "../src/project";
import { normalizePath } from "../src/util";

describe("HMR and Error Handling", () => {
  const tmpDir = normalizePath(resolve("./tests/tmp_hmr"));

  beforeEach(() => {
    mkdirSync(`${tmpDir}/src`, { recursive: true });
    mkdirSync(`${tmpDir}/build/dev/javascript/hmr_test`, { recursive: true });
    writeFileSync(
      `${tmpDir}/gleam.toml`,
      `name = "hmr_test"\nversion = "1.0.0"\ntarget = "javascript"\n`,
    );
  });

  afterEach(() => {
    if (existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  it("should ignore non-gleam files during handleHotUpdate", async () => {
    const p = plugin({ cwd: tmpDir });
    const ctx: any = {
      file: `${tmpDir}/src/style.css`,
      modules: [],
      server: {
        moduleGraph: {
          invalidateModule: vi.fn(),
          getModuleById: vi.fn(),
        },
        ws: { send: vi.fn() },
      },
    };

    const result = await (p as any).handleHotUpdate(ctx);
    expect(result).toBeUndefined();
  });

  it("should invalidate affected modules on gleam file change", async () => {
    // Mock projectBuild before buildStart so tests don't require external gleam binary in CI
    vi.spyOn(projectModule, "projectBuild").mockResolvedValue({
      stdout: "",
      stderr: "",
      durationMs: 15,
    });

    const p = plugin({ cwd: tmpDir });
    // Initialize config in buildStart
    await (p as any).buildStart();

    const gleamFile = `${tmpDir}/src/app.gleam`;
    const mjsFile = `${tmpDir}/build/dev/javascript/hmr_test/app.mjs`;

    const fakeGleamModule = { id: gleamFile, file: gleamFile };
    const fakeMjsModule = { id: mjsFile, file: mjsFile };

    const invalidateModule = vi.fn();
    const getModulesByFile = vi.fn((file: string) => {
      if (file === mjsFile) return new Set([fakeMjsModule]);
      return undefined;
    });

    const ctx: any = {
      file: gleamFile,
      modules: [fakeGleamModule],
      server: {
        moduleGraph: {
          invalidateModule,
          getModulesByFile,
        },
        ws: { send: vi.fn() },
      },
    };

    const affected = await (p as any).handleHotUpdate(ctx);

    expect(affected).toBeDefined();
    expect(affected).toContain(fakeGleamModule);
    expect(affected).toContain(fakeMjsModule);
    expect(invalidateModule).toHaveBeenCalledWith(fakeGleamModule);
    expect(invalidateModule).toHaveBeenCalledWith(fakeMjsModule);
  });

  it("should report compiler errors to Vite overlay when build fails", async () => {
    // Initially mock buildStart to succeed
    const buildSpy = vi.spyOn(projectModule, "projectBuild").mockResolvedValue({
      stdout: "",
      stderr: "",
      durationMs: 10,
    });

    const p = plugin({ cwd: tmpDir });
    await (p as any).buildStart();

    // Now mock projectBuild failure for the hot update
    buildSpy.mockRejectedValue({
      message: "Compile error in broken.gleam",
      stderr: "Syntax error on line 4",
    });

    const gleamFile = `${tmpDir}/src/broken.gleam`;
    const wsSend = vi.fn();

    const ctx: any = {
      file: gleamFile,
      modules: [{ id: gleamFile }],
      server: {
        moduleGraph: {
          invalidateModule: vi.fn(),
          getModuleById: vi.fn(),
        },
        ws: { send: wsSend },
      },
    };

    const affected = await (p as any).handleHotUpdate(ctx);

    expect(affected).toEqual([]);
    expect(wsSend).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        err: expect.objectContaining({
          message: "Compile error in broken.gleam",
          plugin: "vite-plugin-gleam",
          id: gleamFile,
        }),
      }),
    );
  });

  it("should watch direct & transitive local path deps", async () => {
    const uiDir = `${tmpDir}/libs/my_ui`;
    const coreDir = `${tmpDir}/libs/my_core`;
    mkdirSync(`${uiDir}/src`, { recursive: true });
    mkdirSync(`${coreDir}/src`, { recursive: true });

    writeFileSync(
      `${tmpDir}/gleam.toml`,
      [
        `name = "hmr_test"`,
        `version = "1.0.0"`,
        `target = "javascript"`,
        `[dependencies]`,
        `my_ui = { path = "./libs/my_ui" }`,
      ].join("\n"),
    );
    writeFileSync(
      `${uiDir}/gleam.toml`,
      [
        `name = "my_ui"`,
        `version = "1.0.0"`,
        `target = "javascript"`,
        `[dependencies]`,
        `my_core = { path = "../my_core" }`,
      ].join("\n"),
    );
    writeFileSync(
      `${coreDir}/gleam.toml`,
      `name = "my_core"\nversion = "1.0.0"\ntarget = "javascript"\n`,
    );

    const watcherAdd = vi.fn();
    const p = plugin({ cwd: tmpDir });
    await (p as any).configureServer({
      watcher: { add: watcherAdd, on: vi.fn() },
      middlewares: { use: vi.fn() },
    });

    expect(watcherAdd).toHaveBeenCalledWith(`${uiDir}/src`);
    expect(watcherAdd).toHaveBeenCalledWith(`${coreDir}/src`);
    expect(watcherAdd).toHaveBeenCalledWith(`${tmpDir}/gleam.toml`);
  });

  it("should invalidate compiled .mjs on local path dep HMR", async () => {
    vi.spyOn(projectModule, "projectBuild").mockResolvedValue({
      stdout: "",
      stderr: "",
      durationMs: 12,
    });

    const uiDir = `${tmpDir}/libs/my_ui`;
    mkdirSync(`${uiDir}/src`, { recursive: true });
    writeFileSync(
      `${tmpDir}/gleam.toml`,
      [
        `name = "hmr_test"`,
        `version = "1.0.0"`,
        `target = "javascript"`,
        `[dependencies]`,
        `my_ui = { path = "./libs/my_ui" }`,
      ].join("\n"),
    );
    writeFileSync(
      `${uiDir}/gleam.toml`,
      `name = "my_ui"\nversion = "1.0.0"\ntarget = "javascript"\n`,
    );

    const p = plugin({ cwd: tmpDir });
    await (p as any).configureServer({
      watcher: { add: vi.fn(), on: vi.fn() },
      middlewares: { use: vi.fn() },
    });

    const depGleam = `${uiDir}/src/button.gleam`;
    const depMjs = `${tmpDir}/build/dev/javascript/my_ui/button.mjs`;
    const fakeDepMod = { id: depMjs, file: depMjs };
    const invalidateModule = vi.fn();

    const affected = await (p as any).handleHotUpdate({
      file: depGleam,
      modules: [],
      server: {
        moduleGraph: {
          invalidateModule,
          getModulesByFile: vi.fn((f: string) =>
            f === depMjs ? new Set([fakeDepMod]) : undefined,
          ),
        },
        ws: { send: vi.fn() },
      },
    });

    expect(affected).toContain(fakeDepMod);
    expect(invalidateModule).toHaveBeenCalledWith(fakeDepMod);
  });
});
