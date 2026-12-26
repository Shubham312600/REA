# Minimal hardened container for the REA Emulator Gateway (zero external runtime deps).
FROM node:22-alpine AS runtime

RUN apk add --no-cache android-tools && npm install -g tsx@4

ENV NODE_ENV=production
ENV HOME=/tmp
ENV ANDROID_USER_HOME=/tmp/.android
WORKDIR /app

COPY --chown=node:node server/emulator/ ./server/emulator/
COPY --chown=node:node src/features/emulator/emulatorContracts.ts ./src/features/emulator/emulatorContracts.ts

USER node
EXPOSE 8787

CMD ["tsx", "server/emulator/gatewayServer.ts"]
