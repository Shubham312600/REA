# Minimal hardened container for the REA Emulator Gateway (zero external runtime deps).
FROM node:22-alpine AS runtime

RUN apk add --no-cache android-tools

ENV NODE_ENV=production
WORKDIR /app

COPY --chown=node:node server/emulator/ ./server/emulator/
COPY --chown=node:node src/features/emulator/emulatorContracts.ts ./src/features/emulator/emulatorContracts.ts

USER node
EXPOSE 8787

CMD ["node", "--experimental-strip-types", "server/emulator/gatewayServer.ts"]
