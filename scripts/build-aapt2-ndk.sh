#!/usr/bin/env bash
set -euo pipefail

# Reproducible Android NDK build script for librea_aapt2.so across:
#   arm64-v8a, armeabi-v7a, x86_64
#
# Usage:
#   REA_AAPT2_SOURCE_DIR=/path/to/aosp-aapt2-prebuilts \
#   REA_AAPT2_REVISION=<pinned-commit-or-tag> \
#   ANDROID_NDK_HOME=/path/to/android-ndk-r27c \
#   ./scripts/build-aapt2-ndk.sh [--out-dir dist/aapt2-jniLibs] [--android-jar /path/to/android.jar] [--stub-check]
#
# Truth invariants:
# - Never substitutes a host aapt2 executable.
# - Fails closed when REA_AAPT2_SOURCE_DIR is unset unless --stub-check is explicitly requested.
# - Verifies ELF magic, e_machine ABI match, and 16 KiB PT_LOAD alignment on every output .so.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE_DIR="${ROOT_DIR}/native/android/aapt2"
OUT_DIR="${ROOT_DIR}/dist/aapt2-jniLibs"
ANDROID_JAR_INPUT="${REA_ANDROID_JAR_PATH:-}"
STUB_CHECK="false"
BUILD_ROOT="${ROOT_DIR}/.build-aapt2-ndk"
SUPPORTED_ABIS=("arm64-v8a" "armeabi-v7a" "x86_64")
MIN_SDK="${REA_AAPT2_MIN_SDK:-24}"
AAPT2_REV="${REA_AAPT2_REVISION:-unset}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --out-dir)
      OUT_DIR="$2"
      shift 2
      ;;
    --android-jar)
      ANDROID_JAR_INPUT="$2"
      shift 2
      ;;
    --stub-check)
      STUB_CHECK="true"
      shift
      ;;
    --build-dir)
      BUILD_ROOT="$2"
      shift 2
      ;;
    *)
      echo "ERROR: Unknown flag '$1'" >&2
      exit 1
      ;;
  esac
done

NDK_HOME="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
if [[ -z "$NDK_HOME" || ! -f "$NDK_HOME/build/cmake/android.toolchain.cmake" ]]; then
  echo "ERROR: ANDROID_NDK_HOME must point to an Android NDK installation (r27c+ recommended)." >&2
  exit 1
fi

if [[ -z "${REA_AAPT2_SOURCE_DIR:-}" && "$STUB_CHECK" != "true" ]]; then
  echo "ERROR: REA_AAPT2_SOURCE_DIR is not set. Supply pinned AOSP AAPT2 headers and static libraries (arm64-v8a, armeabi-v7a, x86_64), or pass --stub-check for JNI boundary compile checks only." >&2
  exit 2
fi

if ! command -v cmake >/dev/null 2>&1; then
  echo "ERROR: cmake (>= 3.22.1) is required." >&2
  exit 1
fi

READELF_BIN="$(find "$NDK_HOME/toolchains/llvm/prebuilt" -type f -name llvm-readelf 2>/dev/null | head -n 1 || true)"
if [[ -z "$READELF_BIN" ]]; then
  READELF_BIN="$(command -v readelf || true)"
fi

mkdir -p "$OUT_DIR" "$BUILD_ROOT"

for ABI in "${SUPPORTED_ABIS[@]}"; do
  echo "==> Configuring librea_aapt2.so for ABI=${ABI} (minSdk=${MIN_SDK}, stubCheck=${STUB_CHECK})"
  ABI_BUILD_DIR="${BUILD_ROOT}/${ABI}"
  CMAKE_ARGS=(
    -S "$SOURCE_DIR"
    -B "$ABI_BUILD_DIR"
    -DCMAKE_TOOLCHAIN_FILE="$NDK_HOME/build/cmake/android.toolchain.cmake"
    -DANDROID_ABI="$ABI"
    -DANDROID_PLATFORM="android-${MIN_SDK}"
    -DANDROID_STL=c++_static
    -DCMAKE_BUILD_TYPE=Release
    -DREA_AAPT2_REVISION="$AAPT2_REV"
  )

  if [[ "$STUB_CHECK" == "true" && -z "${REA_AAPT2_SOURCE_DIR:-}" ]]; then
    CMAKE_ARGS+=(-DREA_ALLOW_STUB_BUILD=ON)
  else
    CMAKE_ARGS+=(-DREA_AAPT2_SOURCE_DIR="$REA_AAPT2_SOURCE_DIR" -DREA_ALLOW_STUB_BUILD=OFF)
  fi

  cmake "${CMAKE_ARGS[@]}"
  cmake --build "$ABI_BUILD_DIR" --config Release --parallel

  SO_PATH="${ABI_BUILD_DIR}/librea_aapt2.so"
  if [[ ! -s "$SO_PATH" ]]; then
    echo "ERROR: Expected built artifact missing: ${SO_PATH}" >&2
    exit 1
  fi

  if [[ -n "$READELF_BIN" ]]; then
    echo "==> Verifying 16 KiB ELF LOAD alignment for ${ABI}"
    LOAD_ALIGN="$("$READELF_BIN" -lW "$SO_PATH" | awk '/LOAD/ {print $NF}' | sort -u)"
    if [[ -z "$LOAD_ALIGN" ]]; then
      echo "ERROR: Could not read PT_LOAD alignment for ${SO_PATH}" >&2
      exit 1
    fi
    while read -r align_hex; do
      [[ -z "$align_hex" ]] && continue
      align_dec=$((align_hex))
      if (( align_dec < 16384 )); then
        echo "ERROR: ${SO_PATH} PT_LOAD alignment ${align_hex} (${align_dec}) is below 16 KiB (16384)." >&2
        exit 1
      fi
    done <<< "$LOAD_ALIGN"
  fi

  mkdir -p "${OUT_DIR}/${ABI}"
  cp "$SO_PATH" "${OUT_DIR}/${ABI}/librea_aapt2.so"

  node -e "
    const fs = require('node:fs');
    const path = require('node:path');
    import('./scripts/inject-android-plugins.mjs').then(({ verifyAapt2ElfAbi }) => {
      const bytes = fs.readFileSync(process.argv[1]);
      const res = verifyAapt2ElfAbi(bytes, process.argv[2]);
      if (!res.ok) { console.error(res.code + ': ' + res.message); process.exit(1); }
      console.log('Verified ELF ABI:', res.abi, 'machine=' + res.machine);
    });
  " "${OUT_DIR}/${ABI}/librea_aapt2.so" "$ABI"
done

if [[ -n "$ANDROID_JAR_INPUT" ]]; then
  if [[ ! -s "$ANDROID_JAR_INPUT" ]]; then
    echo "ERROR: Specified android.jar framework fixture does not exist or is empty: ${ANDROID_JAR_INPUT}" >&2
    exit 1
  fi
  FIXTURE_DIR="${OUT_DIR}/framework"
  mkdir -p "$FIXTURE_DIR"
  cp "$ANDROID_JAR_INPUT" "${FIXTURE_DIR}/android.jar"
  (cd "$FIXTURE_DIR" && sha256sum android.jar > android.jar.sha256)
  echo "Staged android.jar framework fixture at ${FIXTURE_DIR}/android.jar"
fi

echo "==> Generating SHA-256 checksums in ${OUT_DIR}"
(
  cd "$OUT_DIR"
  find . -type f -name 'librea_aapt2.so' | sort | xargs sha256sum > librea_aapt2.sha256
)

echo "Done. Built ABIs: ${SUPPORTED_ABIS[*]} (stubCheck=${STUB_CHECK})."
