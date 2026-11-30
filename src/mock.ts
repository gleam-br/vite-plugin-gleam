import { existsSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ViteDevServer } from "vite";
import type { GleamProject, GleamPlugin } from "./project";
import { normalizePath } from "./util";

const DEFAULT_MOCK_DELAY = 300;

async function loadMockModule(
  server: ViteDevServer,
  filePath: string,
): Promise<any> {
  const normPath = normalizePath(filePath);
  if (typeof server.ssrLoadModule === "function") {
    const mods = server.moduleGraph?.getModulesByFile?.(normPath);
    if (mods) {
      for (const m of mods) {
        server.moduleGraph.invalidateModule(m);
      }
    }
    return server.ssrLoadModule(normPath);
  }
  const fileUrl = pathToFileURL(filePath).href;
  return import(`${fileUrl}?t=${Date.now()}`);
}

export function setupMockApi(
  server: ViteDevServer,
  project: GleamProject,
  options: GleamPlugin["mock"],
): Promise<void> {
  if (!options) return Promise.resolve();

  const dir = options.dir || "./mock";
  const prefix = options.prefix || "/api";
  const delay =
    typeof options.delay === "number" &&
    Number.isFinite(options.delay) &&
    options.delay >= 0
      ? options.delay
      : DEFAULT_MOCK_DELAY;
  const normalizedPrefix = prefix.endsWith("/")
    ? prefix.slice(0, -1)
    : prefix;
  const { cwd } = project.dir;
  const mockDir = resolve(cwd, dir);
  const normalizedMockDir = normalizePath(mockDir);

  if (!existsSync(mockDir)) {
    project.log(`[mock] Directory not found: ${mockDir}`, true);
    return Promise.resolve();
  }

  project.log(`[mock] Initializing mock server from ${mockDir}`);
  project.log(`[mock] Prefix intercept: ${prefix}`);

  // Load all mock definitions
  let mockData: Record<string, any> = {};

  const loadMocks = async () => {
    mockData = {};
    const files = readdirSync(mockDir).filter((f) => f.endsWith(".js") || f.endsWith(".mjs") || f.endsWith(".ts"));
    for (const file of files) {
      const filePath = join(mockDir, file);
      try {
        const mod = await loadMockModule(server, filePath);
        const data = mod.default || mod;
        Object.assign(mockData, data);
      } catch (err: any) {
        project.log(`[mock] Error loading ${file}: ${err.message}`, true);
      }
    }
  };

  // Initial load (returned so configureServer can await startup)
  const initialLoad = loadMocks();

  // Watch mock files for changes (POSIX-normalized for Windows)
  const reloadIfMock = async (changedPath: string) => {
    const norm = normalizePath(changedPath);
    if (
      norm === normalizedMockDir ||
      norm.startsWith(`${normalizedMockDir}/`)
    ) {
      project.log(`[mock] File changed, reloading mocks...`);
      await loadMocks();
    }
  };
  server.watcher.add(mockDir);
  server.watcher.on("change", reloadIfMock);
  server.watcher.on("add", reloadIfMock);
  server.watcher.on("unlink", reloadIfMock);

  server.middlewares.use((req, res, next) => {
    if (!req.url) return next();

    let urlPath = req.url.split("?")[0];

    // Intercept exact prefix or prefix/ subpaths (not /apiv2)
    if (
      urlPath !== undefined &&
      (urlPath === normalizedPrefix ||
        urlPath.startsWith(`${normalizedPrefix}/`))
    ) {
      urlPath = urlPath.slice(normalizedPrefix.length) || "/";
    } else {
      // Not a mock route
      return next();
    }

    const method = req.method;
    const routeKey = `${method} ${urlPath}`;

    let matchedKey = mockData[routeKey] ? routeKey : undefined;

    if (!matchedKey) {
      for (const pattern of Object.keys(mockData)) {
        const [pMethod, pPath] = pattern.split(" ");
        if (pMethod === method && pPath) {
          if (pPath.includes(":") || pPath.includes("*")) {
            const escaped = pPath
              .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
              .replace(/:[^/]+/g, "([^/]+)")
              .replace(/\*/g, ".*");
            if (new RegExp(`^${escaped}$`).test(urlPath)) {
              matchedKey = pattern;
              break;
            }
          }
        }
      }
    }

    if (matchedKey) {
      project.log(`[mock] Intercepting: ${routeKey} (pattern: ${matchedKey})`);
      res.setHeader("Content-Type", "application/json");

      if (typeof mockData[matchedKey] === "function") {
        return mockData[matchedKey](req, res);
      }

      const payload = JSON.stringify(mockData[matchedKey]);
      if (delay === 0) {
        res.end(payload);
        return;
      }

      setTimeout(() => {
        res.end(payload);
      }, delay);
      return;
    }

    // Prefix matched but no route defined -> 404 JSON
    project.log(`[mock] Not found in mock: ${routeKey}`, true);
    res.setHeader("Content-Type", "application/json");
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "Mock route not found" }));
  });

  return initialLoad;
}
