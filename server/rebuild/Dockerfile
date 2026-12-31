# Isolated Rootless Worker for REA Host Rebuild Service
# Pinned versions ensure reproducible Android resource/DEX rebuilds and signing verification.

# Stage 1: Install committed lockfile runtime dependencies (including fflate and tsx) on glibc Debian
# so native esbuild/tsx binaries and JS modules match the Ubuntu Jammy runtime stage.
FROM oven/bun:1.2.15 AS worker-deps
WORKDIR /deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production \
    && node -e "const p=require('/deps/package.json'); console.log('locked fflate:', p.dependencies.fflate, 'tsx:', p.dependencies.tsx);"

# Stage 2: Rootless Android build & signing worker runtime
FROM eclipse-temurin:17-jdk-jammy AS base

ARG NODE_MAJOR=22
ARG ANDROID_BUILD_TOOLS_VERSION=35.0.0
ARG ANDROID_CMDLINE_TOOLS_REV=11076708
# Verified official SHA-256 for commandlinetools-linux-11076708_latest.zip (Google)
ARG ANDROID_CMDLINE_TOOLS_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258
ARG APKTOOL_VERSION=2.10.0
# Verified official SHA-256 for apktool_2.10.0.jar (iBotPeaches/Apktool)
ARG APKTOOL_SHA256=c0350abbab5314248dfe2ee0c907def4edd14f6faef1f5d372d3d4abd28f0431
ARG SMALI_VERSION=2.5.2
# Optional pinned SHA-256 checksums for legacy Bitbucket JARs; verified whenever non-empty.
# Set REQUIRE_SMALI_CHECKSUMS=true in hardened release builds to fail closed if either is empty.
ARG BAKSMALI_SHA256=""
ARG SMALI_SHA256=""
ARG REQUIRE_SMALI_CHECKSUMS=false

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
    && printf '#!/bin/sh\nexec java -jar /opt/apktool.jar "$@"\n' > /usr/local/bin/apktool \
    && if [ "${REQUIRE_SMALI_CHECKSUMS}" = "true" ] && { [ -z "${BAKSMALI_SHA256}" ] || [ -z "${SMALI_SHA256}" ]; }; then \
         echo "ERROR: REQUIRE_SMALI_CHECKSUMS=true requires non-empty BAKSMALI_SHA256 and SMALI_SHA256." >&2; exit 1; \
       fi \
    && curl -fsSL "https://bitbucket.org/JesusFreke/smali/downloads/baksmali-${SMALI_VERSION}.jar" -o /opt/baksmali.jar \
    && if [ -n "${BAKSMALI_SHA256}" ]; then echo "${BAKSMALI_SHA256}  /opt/baksmali.jar" | sha256sum -c -; fi \
    && BAKSMALI_DIGEST="$(sha256sum /opt/baksmali.jar | awk '{print $1}')" \
    && BAKSMALI_PINNED="$( [ -n "${BAKSMALI_SHA256}" ] && echo true || echo false )" \
    && printf '#!/bin/sh\nexec java -jar /opt/baksmali.jar "$@"\n' > /usr/local/bin/baksmali \
    && curl -fsSL "https://bitbucket.org/JesusFreke/smali/downloads/smali-${SMALI_VERSION}.jar" -o /opt/smali.jar \
    && if [ -n "${SMALI_SHA256}" ]; then echo "${SMALI_SHA256}  /opt/smali.jar" | sha256sum -c -; fi \
    && SMALI_DIGEST="$(sha256sum /opt/smali.jar | awk '{print $1}')" \
    && SMALI_PINNED="$( [ -n "${SMALI_SHA256}" ] && echo true || echo false )" \
    && printf '#!/bin/sh\nexec java -jar /opt/smali.jar "$@"\n' > /usr/local/bin/smali \
    && node -e "const fs=require('node:fs'); fs.writeFileSync('/opt/rea-toolchain-digests.json', JSON.stringify({ cmdtools: { version: '${ANDROID_CMDLINE_TOOLS_REV}', sha256: '${CMDTOOLS_DIGEST}', verifiedByPinnedChecksum: true }, apktool: { version: '${APKTOOL_VERSION}', sha256: '${APKTOOL_DIGEST}', verifiedByPinnedChecksum: true }, baksmali: { version: '${SMALI_VERSION}', sha256: '${BAKSMALI_DIGEST}', verifiedByPinnedChecksum: ${BAKSMALI_PINNED} }, smali: { version: '${SMALI_VERSION}', sha256: '${SMALI_DIGEST}', verifiedByPinnedChecksum: ${SMALI_PINNED} } }, null, 2));" \
    && chmod 0644 /opt/rea-toolchain-digests.json \
    && chmod +x /usr/local/bin/apktool /usr/local/bin/baksmali /usr/local/bin/smali \
    && useradd --create-home --shell /usr/sbin/nologin rea \
    && mkdir -p "${REA_REBUILD_WORKSPACE_ROOT}" \
    && chown -R rea:rea "${REA_REBUILD_WORKSPACE_ROOT}" \
    && chmod 0700 "${REA_REBUILD_WORKSPACE_ROOT}"

WORKDIR /app

# Copy lockfile-installed runtime dependencies and worker source (zero global npm install).
COPY --from=worker-deps --chown=rea:rea /deps/node_modules ./node_modules
COPY --chown=rea:rea package.json bun.lock ./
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
