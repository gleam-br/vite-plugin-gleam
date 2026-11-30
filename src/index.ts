/**
 *
 * Gleam vite plugin to gleam language files.
 *
 */

import { resolve } from "node:path";
import type {
  Plugin,
  UserConfig,
  ConfigEnv,
  HmrContext,
  ModuleNode,
} from "vite";

import { setupMockApi } from "./mock";

import {
  exclude,
  resolveId,
  load,
  transform,
} from "./plugin";

import {
  projectNew,
  projectConfig,
  projectBuild,
  getCompiledMjsPath,
  isGleam,
  getLocalDependenciesPaths,
  type GleamPlugin,
  type GleamProject,
  type GleamConfig,
  type GleamDir,
  type GleamBuild,
  type GleamBuildOut,
} from "./project";

import {
  PLUGIN_NAME,
  GLEAM_CONFIG,
  GLEAM_REGEX_CONFIG,
  LogLevel,
  Ext,
  normalizePath,
} from "./util";

export type {
  GleamPlugin,
  GleamProject,
  GleamConfig,
  GleamDir,
  GleamBuild,
  GleamBuildOut,
};

export { LogLevel, Ext };

/**
 * Gleam plugin to vite runtime.
 *
 * @param options Gleam plugin options.
 * @returns Vite plugin interface.
 */
export default function plugin(options?: GleamPlugin): Plugin {
  let prj = projectNew(options);
  let activeBuild: Promise<GleamBuildOut> | null = null;
  let pendingBuild = false;

  const ensureConfig = async (forceReload = false): Promise<GleamProject> => {
    if (!prj.cfg || forceReload) {
      prj = await projectConfig(prj);
    }
    return prj;
  };

  const runBuild = async (silent = false): Promise<GleamBuildOut> => {
    if (activeBuild) {
      pendingBuild = true;
      await activeBuild.catch(() => undefined);
      if (pendingBuild) {
        pendingBuild = false;
        return runBuild(silent);
      }
    }

    const buildPromise = projectBuild(prj, silent);
    activeBuild = buildPromise;
    try {
      return await buildPromise;
    } finally {
      if (activeBuild === buildPromise) {
        activeBuild = null;
      }
    }
  };

  const watchLocalDeps = (
    server: { watcher: { add: (p: string) => void } },
  ) => {
    const depPaths = getLocalDependenciesPaths(prj);
    for (const p of depPaths) {
      server.watcher.add(p);
      prj.log(`[watch] watching local dependency: ${p}`);
    }
  };

  return {
    name: PLUGIN_NAME,
    config(config: UserConfig, _env: ConfigEnv) {
      return exclude(config);
    },
    async configureServer(server) {
      if (options?.mock) {
        await setupMockApi(server, prj, options.mock);
      }

      // Load gleam.toml before registering local path deps in Vite watcher
      try {
        await ensureConfig();
        watchLocalDeps(server);
        server.watcher.add(normalizePath(resolve(prj.dir.cwd, GLEAM_CONFIG)));
      } catch (err: any) {
        const msg = err?.message || err;
        prj.log(`[watch] could not load ${GLEAM_CONFIG}: ${msg}`, true);
      }
    },
    resolveId(source: string, importer: string | undefined) {
      return resolveId(prj, source, importer);
    },
    load(id: string) {
      return load(prj, id);
    },
    transform(code: string, id: string) {
      return transform(prj, id, code);
    },
    async buildStart() {
      // refresh config gleam.toml
      await ensureConfig(true);

      // serialized gleam build
      await runBuild(true);

      prj.log(`[buildStart] ok!`);
    },
    async handleHotUpdate(ctx: HmrContext): Promise<ModuleNode[] | void> {
      const isGleamToml = GLEAM_REGEX_CONFIG.test(normalizePath(ctx.file));
      if (!isGleam(ctx.file) && !isGleamToml) {
        return;
      }

      try {
        await ensureConfig(isGleamToml);
        if (isGleamToml) {
          watchLocalDeps(ctx.server);
        }
        await runBuild();
        prj.log(`[hotUpdate] ok!`);
        prj.log(`:>[hotUpdate] file: ${ctx.file}`);
      } catch (err: any) {
        // Send structured error to Vite browser error overlay
        ctx.server.ws.send({
          type: "error",
          err: {
            message: err.message || "Gleam compilation failed",
            stack: err.stderr || err.stdout || err.stack || "",
            plugin: PLUGIN_NAME,
            id: ctx.file,
          },
        });
        // Prevent broken module updates from crashing the browser runtime
        return [];
      }

      if (isGleamToml) {
        ctx.server.ws.send({ type: "full-reload" });
        return [];
      }

      // High performance O(1) module resolution and invalidation
      const affectedModules = new Set<ModuleNode>(ctx.modules);

      // Invalidate the .gleam module nodes
      for (const mod of ctx.modules) {
        ctx.server.moduleGraph.invalidateModule(mod);
      }

      // Look up and invalidate the corresponding compiled .mjs module in Vite moduleGraph
      const mjsPath = getCompiledMjsPath(prj, ctx.file);

      if (mjsPath) {
        const mjsMods =
          typeof ctx.server.moduleGraph.getModulesByFile === "function"
            ? ctx.server.moduleGraph.getModulesByFile(mjsPath)
            : undefined;
        if (mjsMods && mjsMods.size > 0) {
          for (const mjsMod of mjsMods) {
            ctx.server.moduleGraph.invalidateModule(mjsMod);
            affectedModules.add(mjsMod);
          }
        } else if (typeof ctx.server.moduleGraph.getModuleById === "function") {
          const mjsMod = ctx.server.moduleGraph.getModuleById(mjsPath);
          if (mjsMod) {
            ctx.server.moduleGraph.invalidateModule(mjsMod);
            affectedModules.add(mjsMod);
          }
        }
      }

      return Array.from(affectedModules);
    },
  };
}
