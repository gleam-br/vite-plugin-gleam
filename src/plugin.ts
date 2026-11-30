/**
 *
 * Vite plugin to gleam language.
 *
 */

import { readFileSync, existsSync, promises } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import type { UserConfig } from "vite";
import MagicString from "magic-string";

import {
  isGleam,
  replaceId,
  getCompiledMjsPath,
  type GleamProject,
} from "./project";

import {
  GLEAM_SRC,
  GLEAM_BUILD,
  GLEAM_CONFIG,
  normalizePath,
} from "./util";

async function findCompiledModule(
  buildDir: string,
  fileName: string,
): Promise<string | null> {
  if (!existsSync(buildDir)) return null;
  const entries = await promises.readdir(buildDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const filePath = resolve(buildDir, entry.name, fileName);
    if (existsSync(filePath)) return normalizePath(filePath);
  }
  return null;
}

/**
 * Resolve the identification file/path gleam to mjs.
 *
 * @param project Gleam project info.
 * @param source Path to source imported by
 * @param importer Path to importer of source
 * @returns Resolved identification gleam to mjs file.
 */
export async function resolveId(
  project: GleamProject,
  source: string,
  importer: string | undefined,
): Promise<string | undefined> {
  const { log, dir: { cwd } } = project;

  if (source.startsWith("gleam:")) {
    const buildDir = resolve(cwd, GLEAM_BUILD);
    const modulePath = source.slice(6);
    if (!modulePath) return undefined;
    if (modulePath === "prelude") {
      return normalizePath(resolve(buildDir, "prelude.mjs"));
    }
    const resolved = await findCompiledModule(buildDir, `${modulePath}.mjs`);
    if (resolved) {
      log(`[resolve-gleam] ok! ${source} -> ${resolved}`);
      return resolved;
    }
    log(`[resolve-gleam] not found: ${source}`, true);
    return undefined;
  }

  if (source.startsWith("hex:")) {
    // resolve prefix `import * from "hex:<package>/<module>"`
    return resolveHex(project, source);
  }

  if (!importer) {
    log(`[resolve] skip: importer is empty`);
    log(`:> skip source ${source}`);
    return undefined;
  }

  const normalizedImporter = normalizePath(importer);
  const normalizedSource = normalizePath(source);

  // Only rewrite relative paths; let Vite resolve bare npm specifiers
  if (!normalizedSource.startsWith(".")) {
    return undefined;
  }

  const normalized = normalize(project, normalizedImporter, normalizedSource);
  if (!normalized) {
    return undefined;
  }

  // relative path to gleam build dir, always POSIX normalized
  const baseDir = resolve(cwd, GLEAM_BUILD, dirname(normalized));
  const id = normalizePath(resolve(baseDir, replaceId(normalizedSource)));

  log(`[resolve] ok!`);
  log(`:>[resolve] normalized: ${normalized}`);
  log(`:>[resolve] id: ${id}`);
  return id;
}

/**
 * Load gleam file representation from compiled .mjs artifact.
 *
 * @param project Gleam project info.
 * @param id Module ID to load.
 * @returns Loaded code and map, or undefined if not a gleam file.
 */
export function load(
  project: GleamProject,
  id: string,
): { code: string; map: any } | undefined {
  if (!isGleam(id)) {
    return;
  }

  const { log, dir: { cwd } } = project;
  const normalizedId = normalizePath(id);

  // Calculate target mjs path
  let targetMjs = getCompiledMjsPath(project, normalizedId);
  if (!targetMjs) {
    const normalized = normalize(project, normalizedId);
    if (normalized) {
      targetMjs = normalizePath(resolve(cwd, GLEAM_BUILD, normalized));
    }
  }

  if (!targetMjs || !existsSync(targetMjs)) {
    log(`:>[load] compiled mjs not found for ${normalizedId}: ${targetMjs}`, true);
    return;
  }

  log(`:>[load] reading compiled ${targetMjs}`);
  const code = readFileSync(targetMjs, { encoding: "utf8" });

  return {
    code,
    map: null,
  };
}

/**
 * Transpile gleam file to js file representation (transform fallback).
 *
 * @param project Gleam project info.
 * @param projectFile Gleam current source file.
 * @param projectFileCode Gleam file code.
 * @returns Gleam code info, code and source map.
 */
export function transform(
  project: GleamProject,
  projectFile: string,
  projectFileCode: string,
): { code: string; map: any } | undefined {
  // If already transpiled JS/MJS code, skip
  if (!isGleam(projectFile)) {
    return;
  }

  const { log, dir: { cwd } } = project;
  const normalizedId = normalizePath(projectFile);
  let path = getCompiledMjsPath(project, normalizedId);
  if (!path) {
    const normalized = normalize(project, normalizedId);
    if (!normalized) {
      return;
    }
    path = normalizePath(resolve(cwd, GLEAM_BUILD, normalized));
  }
  log(`:>[transform] path 'gleam' to 'mjs' ok!`);
  log(`:>[transform] reading...`);
  log(`:> path: ${path}`);

  if (!existsSync(path)) {
    log(`:>[transform] build file does not exist: ${path}`, true);
    return;
  }

  const file = readFileSync(path, { encoding: "utf8" });
  log(`:>[transform] reading ok!`);

  if (projectFileCode === file) {
    return {
      code: file,
      map: null,
    };
  }

  log(`:>[transform] sourcemap...`);
  const ms = new MagicString(projectFileCode);
  if (projectFileCode.length > 0) {
    ms.overwrite(0, projectFileCode.length, file);
  } else {
    ms.append(file);
  }
  const map = ms.generateMap({ source: projectFile, includeContent: true });
  log(`:>[transform] sourcemap ok!`);

  log(`[transform] ok!`);
  log(`:>[transform] file: ${projectFile}`);
  log(`:>[transform] path: ${path}`);

  return {
    code: file,
    map,
  };
}

/**
 * Config runtime exclude gleam ./build directory from Vite dev server and build watchers.
 * Prevents full reload loops during incremental gleam builds.
 *
 * @param config Config runtime.
 * @returns Config runtime.
 */
export function exclude(config: UserConfig): UserConfig {
  config.server ||= {};
  config.server.watch ||= {};

  // 1. Ignore Gleam build output in Vite dev server watcher
  const currentIgnored = config.server.watch.ignored;
  const gleamIgnoredPatterns = ["**/build/dev/javascript/**", "**/build/packages/**"];

  if (!currentIgnored) {
    config.server.watch.ignored = gleamIgnoredPatterns;
  } else if (Array.isArray(currentIgnored)) {
    config.server.watch.ignored = [...currentIgnored, ...gleamIgnoredPatterns];
  } else {
    config.server.watch.ignored = [currentIgnored as any, ...gleamIgnoredPatterns];
  }

  config.build ??= {};
  if (config.build.watch === null) return config;
  if (config.build.watch === undefined) return config;
  if (typeof config.build.watch !== 'object') config.build.watch = {};
  const origin = [config.build.watch.exclude ?? []].flat();
  origin.push(['build', '**'].join(sep));
  config.build.watch.exclude = origin;
  return config;
}

// PRIVATE
//

// Resolve prefix 'hex:'
export function resolveHex(project: GleamProject, source: string): string {
  const { log, dir: { out } } = project;
  const mod = replaceId(source.slice(4));

  if (!mod) {
    const error = `Empty module 'hex:'`;
    log(error, true);
    throw new Error(error);
  }

  const id = normalizePath(`${out}/${mod}`);

  log(`[resolve-hex] ok!`);
  log(`:>[resolve-hex] mod: ${mod}`);
  log(`:>[resolve-hex] path: ${id}`);
  return id;
}

// Normalize relative path to module inside build/dev/javascript
export function normalize(
  project: GleamProject,
  importer: string,
  source = "",
): string | undefined {
  const { cfg, log, dir: { cwd, src } } = project;

  // early skipping
  if (!isGleam(importer) && !source.endsWith("gleam.mjs") && !importer.includes(GLEAM_BUILD)) {
    log(`[resolve] skip: not gleam file`);
    log(`:> skip source ${source}`);
    log(`:> skip importer ${importer}`);
    return;
  }

  if (!cfg) {
    const error = `Not found ${src}/${GLEAM_CONFIG}`;
    log(error, true);
    throw new Error(`ERROR | ${error}`);
  }

  // Map .gleam importers (including local path deps) via O(1) lookup
  if (isGleam(importer)) {
    const compiled = getCompiledMjsPath(project, importer);
    if (compiled && compiled.startsWith(`${project.dir.out}/`)) {
      const depRel = compiled.slice(`${project.dir.out}/`.length);
      log(`[normalize] ok!`);
      log(`:>[normalize] ${depRel}`);
      return depRel;
    }
  }

  // replace importer .gleam with .mjs and normalize to POSIX
  const replaced = normalizePath(replaceId(importer));
  log(`:>[normalize] replaced ${replaced}`);

  // relative identification from cwd
  let path = normalizePath(relative(cwd, replaced));
  log(`:>[normalize] relative ${path}`);

  if (path.startsWith(`${GLEAM_SRC}/`)) {
    path = path.replace(`${GLEAM_SRC}/`, `${cfg.name}/`);
    log(`:>[normalize] 'src' to '${cfg.name}'`);
  } else if (path.startsWith(`${GLEAM_BUILD}/`)) {
    path = path.slice(`${GLEAM_BUILD}/`.length);
  }

  log(`[normalize] ok!`);
  log(`:>[normalize] ${path}`);
  log(`:>[normalize] source: ${source}`);
  log(`:>[normalize] importer: ${importer}`);
  return path;
}

