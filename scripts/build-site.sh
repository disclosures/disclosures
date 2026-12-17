#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

pnpm --filter @disclosures/core build
pnpm --filter @disclosures/field-guide build
pnpm --filter @disclosures/docs build

# Stage all parts before replacing the last successful build.
out=$(mktemp -d ./.site-build.XXXXXX)
chmod 755 "$out"
mkdir -p "$out"/{core,workspace,field-guide}
cp packages/vanilla/{*.html,*.css,home.js,hero.webp,mark.svg} "$out/"
cp packages/core/dist/{styles.css,tokens.css,index.global.js} "$out/core/"
cp packages/workspace/index.js "$out/workspace/"
cp packages/field-guide/dist/{*.json,*.md} "$out/field-guide/"
cp packages/field-guide/schema.json "$out/field-guide/"
cp node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2 "$out/space.woff2"
cp node_modules/@fontsource-variable/space-grotesk/LICENSE "$out/space-LICENSE.txt"
cp LICENSE "$out/LICENSE.txt"
cp -R site/dist "$out/docs"
cp packages/vanilla/mark.svg "$out/docs/favicon.svg"
# Explicit source allowlist excludes local settings and any compiled artifacts.
zip -q "$out/hicks-queue-source.zip" packages/hicks-queue-wm/{LICENSE,README.md,TESTING.md,*.js,*.json,*.css,install.sh,schemas/*.xml,tests/*.mjs}
# Keep one previous build locally, outside the public directory.
if [[ -e dist ]]; then
  previous=.site-build.previous
  if [[ -d "$previous" && -f "$previous/.disclosures-build" && ! -L "$previous" ]]; then
    node -e "require('node:fs').rmSync('.site-build.previous', {recursive: true})"
  fi
  if [[ -e "$previous" ]]; then
    echo "Unexpected backup directory $previous" >&2
    exit 1
  fi
  mv dist "$previous"
  touch "$previous/.disclosures-build"
fi
mv "$out" dist
echo "Site ready in dist/"
