# Isolated Rootless Worker for REA Host Rebuild Service
# Pinned versions ensure reproducible Android resource/DEX rebuilds and signing verification.
FROM eclipse-temurin:17-jdk-jammy AS base

ARG NODE_MAJOR=22
ARG ANDROID_BUILD_TOOLS_VERSION=35.0.0
ARG ANDROID_CMDLINE_TOOLS_REV=11076708
ARG APKTOOL_VERSION=2.10.0
ARG SMALI_VERSION=2.5.2

ENV ANDROID_HOME=/opt/android-sdk
ENV PATH="${ANDROID_HOME}/build-tools/${ANDROID_BUILD_TOOLS_VERSION}:${ANDROID_HOME}/cmdline-tools/latest/bin:${PATH}"
ENV REA_REBUILD_HOST=0.0.0.0
ENV REA_REBUILD_PORT=4100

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
    && unzip -q /tmp/cmdtools.zip -d "${ANDROID_HOME}/cmdline-tools" \
    && mv "${ANDROID_HOME}/cmdline-tools/cmdline-tools" "${ANDROID_HOME}/cmdline-tools/latest" \
    && rm -f /tmp/cmdtools.zip \
    && yes | sdkmanager --licenses >/dev/null \
    && sdkmanager "build-tools;${ANDROID_BUILD_TOOLS_VERSION}" \
    && curl -fsSL "https://github.com/iBotPeaches/Apktool/releases/download/v${APKTOOL_VERSION}/apktool_${APKTOOL_VERSION}.jar" -o /opt/apktool.jar \
    && printf '#!/bin/sh\nexec java -jar /opt/apktool.jar "$@"\n' > /usr/local/bin/apktool \
    && curl -fsSL "https://github.com/JesusFreke/smali/releases/download/v${SMALI_VERSION}/baksmali-${SMALI_VERSION}.jar" -o /opt/baksmali.jar \
    && printf '#!/bin/sh\nexec java -jar /opt/baksmali.jar "$@"\n' > /usr/local/bin/baksmali \
    && curl -fsSL "https://github.com/JesusFreke/smali/releases/download/v${SMALI_VERSION}/smali-${SMALI_VERSION}.jar" -o /opt/smali.jar \
    && printf '#!/bin/sh\nexec java -jar /opt/smali.jar "$@"\n' > /usr/local/bin/smali \
    && chmod +x /usr/local/bin/apktool /usr/local/bin/baksmali /usr/local/bin/smali \
    && useradd --create-home --shell /usr/sbin/nologin rea

USER rea
WORKDIR /app

COPY --chown=rea:rea server/rebuild/ ./server/rebuild/

EXPOSE 4100
# Provide REA_REBUILD_BEARER_TOKEN and REA_REBUILD_ALLOWED_ORIGIN via runtime secrets (never baked into image).
CMD ["node", "--experimental-strip-types", "server/rebuild/hostServer.ts"]
