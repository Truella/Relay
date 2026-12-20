#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
sample="$(mktemp -d)"
trap 'rm -rf -- "$sample"' EXIT

pnpm --filter @relay/core pack --pack-destination "$sample"
pnpm --filter @relay/agentic-web pack --pack-destination "$sample"
cp examples/quickstart/index.mjs "$sample/index.mjs"
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const { packageManager } = JSON.parse(readFileSync("package.json", "utf8"));
  writeFileSync(process.argv[1], JSON.stringify({
    name: "relay-quickstart",
    private: true,
    packageManager,
  }) + "\n");
' "$sample/package.json"

(
  cd "$sample"
  core=(relay-core-*.tgz)
  adapter=(relay-agentic-web-*.tgz)
  expected="$(printf '%s\n' package/LICENSE package/dist/index.d.ts package/dist/index.js package/package.json)"
  for tarball in "${core[0]}" "${adapter[0]}"; do
    actual="$(LC_ALL=C tar -tzf "$tarball" | LC_ALL=C sort)"
    diff -u <(printf '%s\n' "$expected") <(printf '%s\n' "$actual")
  done
  printf 'overrides:\n  "@relay/core": "file:./%s"\n' "${core[0]}" > pnpm-workspace.yaml
  pnpm add "./${core[0]}" "./${adapter[0]}"
  node index.mjs
)
