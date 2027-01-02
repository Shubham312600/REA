# Isolated Rootless Worker for REA Host Rebuild Service
# Pinned versions ensure reproducible Android resource/DEX rebuilds and signing verification.

# Stage 1: Install committed lockfile runtime dependencies (including fflate and tsx) on glibc Debian
# so native esbuild/tsx binaries and JS modules match the Ubuntu Jammy runtime stage.
FROM node:22-bookworm-slim AS worker-deps
WORKDIR /deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && node -e "const p=require('/deps/package.json'); console.log('locked fflate:', p.dependencies.fflate, 'tsx:', p.dependencies.tsx);"

# Stage 2: Rootless Android build & signing worker runtime (aligned with CI JDK 21 & mobile smali 3.0.10)
FROM eclipse-temurin:21-jdk-jammy AS base

ARG NODE_MAJOR=22
ARG ANDROID_BUILD_TOOLS_VERSION=35.0.0
ARG ANDROID_CMDLINE_TOOLS_REV=11076708
# Verified official SHA-256 for commandlinetools-linux-11076708_latest.zip (Google)
ARG ANDROID_CMDLINE_TOOLS_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258
ARG APKTOOL_VERSION=2.10.0
# Verified official SHA-256 for apktool_2.10.0.jar (iBotPeaches/Apktool)
ARG APKTOOL_SHA256=c0350abbab5314248dfe2ee0c907def4edd14f6faef1f5d372d3d4abd28f0431

# Pinned Google Maven com.android.tools.smali:3.0.10 artifacts (matches mobile scripts/inject-android-plugins.mjs)
ARG SMALI_VERSION=3.0.10
ARG SMALI_SHA256="b54c34f7a1b769b1e637f8a26909c68f399c273f3e5cde3e308e91107c135305"
ARG BAKSMALI_SHA256="7d6578dfe5c44f1984b64268e91834432b0942d49e08186a501039dd92b58213"
ARG SMALI_DEXLIB2_SHA256="688dee6a46962a4dd1774b64be926534b0b6504bfd5d5c9f89c0f5af284f50c1"
ARG SMALI_UTIL_SHA256="cc2ef8349765644e4b15371f2c9f77d69b5412a094a38fe5fd992a124b7322fe"
ARG REQUIRE_SMALI_CHECKSUMS=true

# Verified Maven Central runtime classpath dependencies for com.android.tools.smali:3.0.10
ARG GUAVA_SHA256="32ac2ed709d96d278b5d2e3e5cea178fa4939939c525fb647532f013308db309"
ARG FAILUREACCESS_SHA256="a171ee4c734dd2da837e4b16be9df4661afab72a41adaf31eb84dfdaf936ca26"
ARG JCOMMANDER_SHA256="fa7552d2831a2b20778d86851d093edca68fbc0a77f792b6223110e4fae67a70"
ARG ANTLR_RUNTIME_SHA256="ce3fc8ecb10f39e9a3cddcbb2ce350d272d9cd3d0b1e18e6fe73c3b9389c8734"
ARG ANTLR_SHA256="5ac36c2acfb0a0f3d37dafe20b5b570f2643e2d000c648d44503c2738be643df"
ARG ST4_SHA256="58caabc40c9f74b0b5993fd868e0f64a50c0759094e6a251aaafad98edfc7a3b"
ARG STRINGTEMPLATE_SHA256="f66ce72e965e5301cb0f020e54d2ba6ad76feb91b3cbfc30dbbf00c06a6df6d7"
ARG ANTLR2_SHA256="88fbda4b912596b9f56e8e12e580cc954bacfb51776ecfddd3e18fc1cf56dc4c"
ARG JSR305_SHA256="766ad2a0783f2687962c8ad74ceecc38a28b9f72a2d085ee438b7813e928d0c7"

ARG TSX_VERSION=4.23.16

ENV ANDROID_HOME=/opt/android-sdk
ENV PATH="/app/node_modules/.bin:${ANDROID_HOME}/build-tools/${ANDROID_BUILD_TOOLS_VERSION}:${ANDROID_HOME}/cmdline-tools/latest/bin:${PATH}"
ENV REA_REBUILD_HOST=0.0.0.0
ENV REA_REBUILD_PORT=4100
ENV REA_REBUILD_WORKSPACE_ROOT=/home/rea/workspace
ENV REA_TOOLCHAIN_DIGESTS_PATH=/opt/rea-toolchain-digests.json

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg unzip \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update && apt-get install -y --no-install-recommends nodejs \
    && node -e "const major = Number(process.versions.node.split('.')[0]); if (major < 22) throw new Error('Node 22+ required, got ' + process.version);" \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p "${ANDROID_HOME}/cmdline-tools" \
    && curl -fsSL "https://dl.google.com/android/repository/commandlinetools-linux-${ANDROID_CMDLINE_TOOLS_REV}_latest.zip" -o /tmp/cmdtools.zip \
    && echo "${ANDROID_CMDLINE_TOOLS_SHA256}  /tmp/cmdtools.zip" | sha256sum -c - \
    && CMDTOOLS_DIGEST="$(sha256sum /tmp/cmdtools.zip | awk '{print $1}')" \
    && unzip -q /tmp/cmdtools.zip -d "${ANDROID_HOME}/cmdline-tools" \
    && mv "${ANDROID_HOME}/cmdline-tools/cmdline-tools" "${ANDROID_HOME}/cmdline-tools/latest" \
    && rm -f /tmp/cmdtools.zip \
    && yes | sdkmanager --licenses >/dev/null \
    && sdkmanager "build-tools;${ANDROID_BUILD_TOOLS_VERSION}" \
    && curl -fsSL "https://github.com/iBotPeaches/Apktool/releases/download/v${APKTOOL_VERSION}/apktool_${APKTOOL_VERSION}.jar" -o /opt/apktool.jar \
    && echo "${APKTOOL_SHA256}  /opt/apktool.jar" | sha256sum -c - \
    && APKTOOL_DIGEST="$(sha256sum /opt/apktool.jar | awk '{print $1}')" \
    && printf '%s\n' \
         '#!/bin/sh' \
         'if [ "${1:-}" = "b" ] || [ "${1:-}" = "build" ]; then' \
         '  has_aapt=0' \
         '  for arg in "$@"; do' \
         '    case "$arg" in' \
         '      -a|--aapt|--aapt=*) has_aapt=1; break ;;' \
         '    esac' \
         '  done' \
         '  if [ "$has_aapt" -eq 0 ] && command -v aapt2 >/dev/null 2>&1; then' \
         '    cmd="$1"' \
         '    shift' \
         '    exec java -jar /opt/apktool.jar "$cmd" --aapt "$(command -v aapt2)" "$@"' \
         '  fi' \
         'fi' \
         'exec java -jar /opt/apktool.jar "$@"' \
       > /usr/local/bin/apktool \
    && if [ "${REQUIRE_SMALI_CHECKSUMS}" = "true" ] && { [ -z "${BAKSMALI_SHA256}" ] || [ -z "${SMALI_SHA256}" ] || [ -z "${SMALI_DEXLIB2_SHA256}" ] || [ -z "${SMALI_UTIL_SHA256}" ]; }; then \
         echo "ERROR: REQUIRE_SMALI_CHECKSUMS=true requires non-empty SHA-256 digests for all smali ${SMALI_VERSION} JARs." >&2; exit 1; \
       fi \
    && mkdir -p /opt/smali-lib \
    && curl -fsSL "https://dl.google.com/dl/android/maven2/com/android/tools/smali/smali/${SMALI_VERSION}/smali-${SMALI_VERSION}.jar" -o "/opt/smali-lib/smali-${SMALI_VERSION}.jar" \
    && curl -fsSL "https://dl.google.com/dl/android/maven2/com/android/tools/smali/smali-baksmali/${SMALI_VERSION}/smali-baksmali-${SMALI_VERSION}.jar" -o "/opt/smali-lib/smali-baksmali-${SMALI_VERSION}.jar" \
    && curl -fsSL "https://dl.google.com/dl/android/maven2/com/android/tools/smali/smali-dexlib2/${SMALI_VERSION}/smali-dexlib2-${SMALI_VERSION}.jar" -o "/opt/smali-lib/smali-dexlib2-${SMALI_VERSION}.jar" \
    && curl -fsSL "https://dl.google.com/dl/android/maven2/com/android/tools/smali/smali-util/${SMALI_VERSION}/smali-util-${SMALI_VERSION}.jar" -o "/opt/smali-lib/smali-util-${SMALI_VERSION}.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/com/google/guava/guava/31.1-android/guava-31.1-android.jar" -o "/opt/smali-lib/guava-31.1-android.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/com/google/guava/failureaccess/1.0.1/failureaccess-1.0.1.jar" -o "/opt/smali-lib/failureaccess-1.0.1.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/org/jcommander/jcommander/1.85/jcommander-1.85.jar" -o "/opt/smali-lib/jcommander-1.85.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/org/antlr/antlr-runtime/3.5.2/antlr-runtime-3.5.2.jar" -o "/opt/smali-lib/antlr-runtime-3.5.2.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/org/antlr/antlr/3.5.2/antlr-3.5.2.jar" -o "/opt/smali-lib/antlr-3.5.2.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/org/antlr/ST4/4.0.8/ST4-4.0.8.jar" -o "/opt/smali-lib/ST4-4.0.8.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/org/antlr/stringtemplate/3.2.1/stringtemplate-3.2.1.jar" -o "/opt/smali-lib/stringtemplate-3.2.1.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/antlr/antlr/2.7.7/antlr-2.7.7.jar" -o "/opt/smali-lib/antlr-2.7.7.jar" \
    && curl -fsSL "https://repo.maven.apache.org/maven2/com/google/code/findbugs/jsr305/3.0.2/jsr305-3.0.2.jar" -o "/opt/smali-lib/jsr305-3.0.2.jar" \
    && printf "%s  %s\n" \
         "${SMALI_SHA256}" "/opt/smali-lib/smali-${SMALI_VERSION}.jar" \
         "${BAKSMALI_SHA256}" "/opt/smali-lib/smali-baksmali-${SMALI_VERSION}.jar" \
         "${SMALI_DEXLIB2_SHA256}" "/opt/smali-lib/smali-dexlib2-${SMALI_VERSION}.jar" \
         "${SMALI_UTIL_SHA256}" "/opt/smali-lib/smali-util-${SMALI_VERSION}.jar" \
         "${GUAVA_SHA256}" "/opt/smali-lib/guava-31.1-android.jar" \
         "${FAILUREACCESS_SHA256}" "/opt/smali-lib/failureaccess-1.0.1.jar" \
         "${JCOMMANDER_SHA256}" "/opt/smali-lib/jcommander-1.85.jar" \
         "${ANTLR_RUNTIME_SHA256}" "/opt/smali-lib/antlr-runtime-3.5.2.jar" \
         "${ANTLR_SHA256}" "/opt/smali-lib/antlr-3.5.2.jar" \
         "${ST4_SHA256}" "/opt/smali-lib/ST4-4.0.8.jar" \
         "${STRINGTEMPLATE_SHA256}" "/opt/smali-lib/stringtemplate-3.2.1.jar" \
         "${ANTLR2_SHA256}" "/opt/smali-lib/antlr-2.7.7.jar" \
         "${JSR305_SHA256}" "/opt/smali-lib/jsr305-3.0.2.jar" \
       | sha256sum -c - \
    && BAKSMALI_DIGEST="$(sha256sum /opt/smali-lib/smali-baksmali-${SMALI_VERSION}.jar | awk '{print $1}')" \
    && SMALI_DIGEST="$(sha256sum /opt/smali-lib/smali-${SMALI_VERSION}.jar | awk '{print $1}')" \
    && SMALI_DEXLIB2_DIGEST="$(sha256sum /opt/smali-lib/smali-dexlib2-${SMALI_VERSION}.jar | awk '{print $1}')" \
    && SMALI_UTIL_DIGEST="$(sha256sum /opt/smali-lib/smali-util-${SMALI_VERSION}.jar | awk '{print $1}')" \
    && printf '#!/bin/sh\nexec java -cp "/opt/smali-lib/*" com.android.tools.smali.baksmali.Main "$@"\n' > /usr/local/bin/baksmali \
    && printf '#!/bin/sh\nexec java -cp "/opt/smali-lib/*" com.android.tools.smali.smali.Main "$@"\n' > /usr/local/bin/smali \
    && node -e "const fs=require('node:fs'); fs.writeFileSync('/opt/rea-toolchain-digests.json', JSON.stringify({ cmdtools: { version: '${ANDROID_CMDLINE_TOOLS_REV}', sha256: '${CMDTOOLS_DIGEST}', verifiedByPinnedChecksum: true }, apktool: { version: '${APKTOOL_VERSION}', sha256: '${APKTOOL_DIGEST}', verifiedByPinnedChecksum: true }, baksmali: { version: '${SMALI_VERSION}', sha256: '${BAKSMALI_DIGEST}', verifiedByPinnedChecksum: true }, smali: { version: '${SMALI_VERSION}', sha256: '${SMALI_DIGEST}', verifiedByPinnedChecksum: true }, smaliDexlib2: { version: '${SMALI_VERSION}', sha256: '${SMALI_DEXLIB2_DIGEST}', verifiedByPinnedChecksum: true }, smaliUtil: { version: '${SMALI_VERSION}', sha256: '${SMALI_UTIL_DIGEST}', verifiedByPinnedChecksum: true } }, null, 2));" \
    && chmod 0644 /opt/rea-toolchain-digests.json \
    && chmod +x /usr/local/bin/apktool /usr/local/bin/baksmali /usr/local/bin/smali \
    && /usr/local/bin/baksmali --version \
    && /usr/local/bin/smali --version \
    && useradd --create-home --shell /usr/sbin/nologin rea \
    && mkdir -p "${REA_REBUILD_WORKSPACE_ROOT}" \
    && chown -R rea:rea "${REA_REBUILD_WORKSPACE_ROOT}" \
    && chmod 0700 "${REA_REBUILD_WORKSPACE_ROOT}"

WORKDIR /app

# Copy lockfile-installed runtime dependencies and worker source (zero global npm install).
COPY --from=worker-deps --chown=rea:rea /deps/node_modules ./node_modules
COPY --chown=rea:rea package.json package-lock.json ./
COPY --chown=rea:rea server/rebuild/ ./server/rebuild/

# Fail the image build immediately if any required runtime module (fflate, tsx) fails to resolve.
RUN node -e "const fflate = require('fflate'); if (typeof fflate.unzipSync !== 'function') throw new Error('fflate.unzipSync missing'); console.log('runtime deps OK: fflate');" \
    && tsx --version

USER rea

EXPOSE 4100

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${REA_REBUILD_PORT}/health" || exit 1

# Provide REA_REBUILD_BEARER_TOKEN, REA_REBUILD_ALLOWED_ORIGIN, and optional REA_SIGNING_PROFILES_JSON
# via runtime secrets (never baked into image).
CMD ["tsx", "server/rebuild/hostServer.ts"]
