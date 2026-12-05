// Assembles a Cloudflare Pages (advanced mode) deployment from the vinext
// Worker build: static client files at the root and the server bundle as the
// `_worker.js` directory. Run after `vinext build`; deploy from dist/pages.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const out = join(dist, "pages");
const publicDir = join(out, "public");
const workerConfig = JSON.parse(
  readFileSync(join(dist, "server", "wrangler.json"), "utf8"),
);

// Build metadata and the Worker-only config are not part of the Pages upload.
const excluded = /[/\\](\.vite|\.wrangler|\.assetsignore|wrangler\.json)$/;
const keep = (source) => !excluded.test(source);

rmSync(out, { recursive: true, force: true });
mkdirSync(publicDir, { recursive: true });
cpSync(join(dist, "client"), publicDir, { recursive: true, filter: keep });
cpSync(join(dist, "server"), join(publicDir, "_worker.js"), {
  recursive: true,
  filter: keep,
});

// Hashed assets are served straight from the Pages CDN; everything else goes
// through the vinext app router in _worker.js.
writeFileSync(
  join(publicDir, "_routes.json"),
  `${JSON.stringify({ version: 1, include: ["/*"], exclude: ["/assets/*"] }, null, 2)}\n`,
);

writeFileSync(
  join(out, "wrangler.json"),
  `${JSON.stringify(
    {
      name: workerConfig.name,
      pages_build_output_dir: "./public",
      compatibility_date: workerConfig.compatibility_date,
      compatibility_flags: workerConfig.compatibility_flags,
    },
    null,
    2,
  )}\n`,
);

// `vinext build` leaves a .wrangler/deploy redirect at the project root that
// points wrangler at the Worker config. A redirect next to the Pages config
// takes precedence for commands run from dist/pages, so both can coexist.
mkdirSync(join(out, ".wrangler", "deploy"), { recursive: true });
writeFileSync(
  join(out, ".wrangler", "deploy", "config.json"),
  `${JSON.stringify({ configPath: "../../wrangler.json", auxiliaryWorkers: [] })}\n`,
);

console.log(`Pages output ready in ${out}`);
