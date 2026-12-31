import { defineConfig, loadEnv } from "vite";
import { readFileSync } from "node:fs";

// Development convenience only. Production uses nginx/runpod.conf.
export default defineConfig(({ mode }) => {
  // Browser tests use mocked endpoints and must not inherit private defaults.
  const env = mode === "test" ? {} : { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const defaults = new Map<string, string>();
  const models: Record<string, { endpointId: string; serverAuth: boolean }> = {};
  for (const [model, prefix] of [["base", "RUNPOD"], ["turbo", "RUNPOD_TURBO"], ["heretic", "RUNPOD_HERETIC"]]) {
    const url = /^https:\/\/api\.runpod\.ai\/v2\/([A-Za-z0-9_-]+)(?:\/(?:run|runsync|health))?\/?$/.exec(env[`${prefix}_ENDPOINT_URL`] || "");
    const id = env[`${prefix}_ENDPOINT_ID`] || url?.[1] || "";
    const key = env[`${prefix}_API_KEY`] || "";
    if (/^[A-Za-z0-9_-]+$/.test(id) && key && !/[\r\n]/.test(key)) {
      if (url && url[1] !== id) throw new Error(`${prefix} endpoint ID and URL disagree.`);
      if (defaults.has(id)) throw new Error("Base, Turbo, and Heretic defaults must use separate endpoint IDs.");
      defaults.set(id, key);
      models[model] = { endpointId: id, serverAuth: true };
    }
  }
  return {
  plugins: [{
    name: "private-runpod-defaults",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split("?")[0] || "";
        if (pathname.startsWith("/api/runpod")) {
          const match = /^\/api\/runpod\/([A-Za-z0-9_-]+)\/(run|health|status\/[A-Za-z0-9_-]+|cancel\/[A-Za-z0-9_-]+)$/.exec(pathname);
          if (!match) {
            response.statusCode = 404;
            response.end();
            return;
          }
          const [, endpoint, action] = match;
          const allowedMethod = action === "run" || action.startsWith("cancel/") ? "POST" : "GET";
          if (request.method !== allowedMethod) {
            response.statusCode = 405;
            response.end();
            return;
          }
          const override = request.headers["x-runpod-api-key"];
          const key = typeof override === "string" && override && !/[\r\n]/.test(override) ? override : defaults.get(endpoint);
          if (!key) {
            response.statusCode = 401;
            response.end();
            return;
          }
          return next();
        }
        if (pathname !== "/config.json" || !defaults.size) return next();
        const config = JSON.parse(readFileSync(new URL("./public/config.json", import.meta.url), "utf8"));
        config.models = { ...config.models };
        for (const [model, connection] of Object.entries(models)) {
          const preset = config.models[model];
          const matching = preset?.endpointId === connection.endpointId;
          const profile = matching ? preset : {};
          config.models[model] = { ...profile, ...connection, models: undefined };
        }
        if (models.base) {
          const { models: unused, ...base } = config.models.base;
          Object.assign(config, base);
        }
        response.setHeader("Content-Type", "application/json");
        response.setHeader("Cache-Control", "no-store");
        response.end(JSON.stringify(config));
      });
    },
  }],
  server: {
    proxy: {
      "/api/runpod": {
        target: "https://api.runpod.ai",
        changeOrigin: true,
        rewrite: (path) => path.split("?")[0].replace(/^\/api\/runpod/, "/v2"),
        configure(proxy) {
          proxy.on("proxyReq", (request, incoming) => {
            const pathname = (incoming.url || "").split("?")[0];
            const endpoint = /^\/(?:api\/runpod|v2)\/([A-Za-z0-9_-]+)\/(?:run|health|status\/[A-Za-z0-9_-]+|cancel\/[A-Za-z0-9_-]+)$/.exec(pathname)?.[1];
            const override = incoming.headers["x-runpod-api-key"];
            const key = typeof override === "string" && override && !/[\r\n]/.test(override) ? override : defaults.get(endpoint || "");
            request.removeHeader("Authorization");
            request.removeHeader("Cookie");
            if (key)
              request.setHeader("Authorization", `Bearer ${key}`);
            request.removeHeader("x-runpod-api-key");
          });
        },
      },
    },
  },
  };
});
