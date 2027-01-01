#!/usr/bin/env bash
set -euo pipefail

SBOM_DIR="${SBOM_DIR:-binary-releases/sbom}"
PKG_CACHE_PATH="${PKG_CACHE_PATH:-$(mktemp -d)}"
export PKG_CACHE_PATH

expected_node="$(tr -d '[:space:]' < .nvmrc)"
expected_node="${expected_node#v}"

makefile_node="$(make -pn -f Makefile 2>/dev/null | sed -n 's/^PKG_NODE_VERSION := //p' | head -n 1)"
if [ "$makefile_node" != "$expected_node" ]; then
  echo "ERROR: Makefile PKG_NODE_VERSION '${makefile_node}' does not match .nvmrc '${expected_node}'" >&2
  exit 1
fi

mkdir -p "${SBOM_DIR}"
targets=(alpine-x64 alpine-arm64 linux-x64 linux-arm64 linuxstatic-x64 linuxstatic-arm64 macos-x64 macos-arm64 win-x64)

failed=0
rows=()
for target in "${targets[@]}"; do
  if ! npx --no-install pkg-fetch -n "node${makefile_node}" -p "${target%-*}" -a "${target##*-}" >/dev/null; then
    echo "ERROR: ${target}: could not fetch the Node.js base binary" >&2
    failed=1
    continue
  fi
  f="$(find "${PKG_CACHE_PATH}" -type f -name "fetched-v${makefile_node}-${target}" | head -n 1)"
  strs="$(strings -a "$f")"

  node_versions="$(grep -oE 'nodejs\.org/download/release/v[0-9]+\.[0-9]+\.[0-9]+/node-v[0-9]+\.[0-9]+\.[0-9]+\.tar\.gz' <<<"$strs" | grep -oE 'node-v[0-9]+\.[0-9]+\.[0-9]+' | sed 's/^node-v//' | sort -u || true)"
  openssl_versions="$(grep -oE '^OpenSSL [0-9]+\.[0-9]+\.[0-9]+' <<<"$strs" | awk '{print $2}' | sort -u || true)"

  if [ -z "$node_versions" ] || [ -z "$openssl_versions" ]; then
    echo "ERROR: ${target}: could not read Node.js/OpenSSL version (node='${node_versions}' openssl='${openssl_versions}')" >&2
    failed=1
    continue
  fi
  if [ "$(wc -l <<<"$node_versions")" -ne 1 ] || [ "$(wc -l <<<"$openssl_versions")" -ne 1 ]; then
    echo "ERROR: ${target}: more than one version found (node='${node_versions//$'\n'/,}' openssl='${openssl_versions//$'\n'/,}')" >&2
    failed=1
    continue
  fi

  echo "${target}: node ${node_versions}, openssl ${openssl_versions}"
  if [ "$node_versions" != "$expected_node" ]; then
    echo "ERROR: ${target}: embedded Node.js ${node_versions} does not match .nvmrc ${expected_node}" >&2
    failed=1
  fi
  rows+=("${target}|${node_versions}|${openssl_versions}")
done

if [ "$failed" -ne 0 ]; then
  exit 1
fi

jq -n --arg rows "$(printf '%s\n' "${rows[@]}")" '
  [$rows | split("\n")[] | select(length > 0) | split("|") | {binary: .[0], node: .[1], openssl: .[2]}]
' > "${SBOM_DIR}/embedded-runtime.json"

jq -n --argjson rt "$(cat "${SBOM_DIR}/embedded-runtime.json")" '
  ($rt | map(.node) | unique) as $nodes
  | ($rt | map(.openssl) | unique) as $ssl
  | {
      bomFormat: "CycloneDX",
      specVersion: "1.5",
      version: 1,
      metadata: {component: {type: "application", name: "snyk-cli-embedded-runtime", "bom-ref": "snyk-cli-embedded-runtime"}},
      components: (
        ($nodes | map({type: "library", name: "node", version: ., purl: ("pkg:generic/node@" + .), "bom-ref": ("pkg:generic/node@" + .)}))
        + ($ssl | map({type: "library", name: "openssl", version: ., purl: ("pkg:generic/openssl@" + .), "bom-ref": ("pkg:generic/openssl@" + .)}))
      )
    }
' > "${SBOM_DIR}/embedded-runtime.cdx.json"

echo "Wrote ${SBOM_DIR}/embedded-runtime.cdx.json"
