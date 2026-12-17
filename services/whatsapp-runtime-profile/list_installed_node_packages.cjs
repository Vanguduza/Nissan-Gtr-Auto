const fs = require("node:fs");
const path = require("node:path");

const packages = new Map();
const visited = new Set();

function scanModules(directory) {
  if (!fs.existsSync(directory)) return;

  const actualDirectory = fs.realpathSync(directory);
  if (visited.has(actualDirectory)) return;
  visited.add(actualDirectory);

  for (const name of fs.readdirSync(directory)) {
    if (name.startsWith(".")) continue;

    const entry = path.join(directory, name);
    if (name.startsWith("@")) {
      for (const scopedName of fs.readdirSync(entry)) {
        scanPackage(path.join(entry, scopedName));
      }
      continue;
    }
    scanPackage(entry);
  }
}

function scanPackage(directory) {
  const manifestPath = path.join(directory, "package.json");
  if (!fs.existsSync(manifestPath)) return;

  const { name, version, license } = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (typeof name !== "string" || typeof version !== "string") {
    throw Error("Installed package is missing its name or version");
  }
  packages.set(name + "@" + version, {
    name,
    version,
    license: typeof license === "string" ? license : null,
  });
  scanModules(path.join(directory, "node_modules"));
}

scanModules(process.argv[2] || "/app/node_modules");
if (!packages.size) throw Error("No installed package manifests were found");

const entries = [...packages.entries()].sort(([first], [second]) => first.localeCompare(second));
console.log(JSON.stringify({ node: process.version, packages: entries.map(([, value]) => value) }, null, 2));
