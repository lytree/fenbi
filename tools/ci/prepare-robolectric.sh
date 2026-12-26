#!/usr/bin/env bash
# Robolectric 4.14.1 SDK35 fixture. Verify exact Maven Central bytes before placing in local Maven cache.
# A shared CI runner's Maven Central exit can return 429 for the ~200 MB SDK artifact.
set -euo pipefail
version=15-robolectric-12650502-i7
artifact=android-all-instrumented
relative="org/robolectric/${artifact}/${version}"
repository="${ROBOLECTRIC_M2_REPO:-$HOME/.m2/repository}"
target="${repository}/${relative}"
mkdir -p "$target"

verified() {
  local file="$1" expected="$2"
  [[ -f "$file" ]] && printf '%s  %s\n' "$expected" "$file" | sha512sum -c --status
}

prepare() {
  local extension="$1" expected="$2" name file part base
  name="${artifact}-${version}.${extension}"
  file="${target}/${name}"
  if ! verified "$file" "$expected"; then
    part="$(mktemp "${target}/.${name}.part.XXXXXX")"
    trap 'rm -f -- "$part"' RETURN
    # Google Cloud's official Maven Central mirror, then the canonical Central host.
    for base in https://maven-central.storage-download.googleapis.com/maven2 https://repo.maven.apache.org/maven2; do
      if curl --fail --silent --show-error --location --retry 2 --retry-all-errors --retry-delay 3 \
        --connect-timeout 20 --max-time 300 --output "$part" "${base}/${relative}/${name}" && verified "$part" "$expected"; then
        mv -f -- "$part" "$file"
        break
      fi
    done
    rm -f -- "$part"
    trap - RETURN
  fi
  if ! verified "$file" "$expected"; then
    echo "::error::Cannot download verified ${artifact}:${version} (${extension}); refusing unverified bytes." >&2
    return 1
  fi
  # Robolectric's MavenArtifactFetcher uses these SHA-512 sidecars on first download.
  printf '%s' "$expected" >"${file}.sha512"
  echo "Verified Robolectric ${version}.${extension}"
}

prepare pom 2fd37e590a1cc4e661975041a53a307f27e01aa56a4f391325d6644a435d46ce194f1ee9f8acaf8dfd164f8a9fe9b86fe2a0045b515964a3e8d7f02042732c3c
prepare jar 87bdd0341838f5f630e1ff412ab29cb2f06e0f8cb7751f14679d11b4ee6084873001f8f6a8581ae6e139fa7c9a654b632412827430f984ebecc3c2588674f7e7
