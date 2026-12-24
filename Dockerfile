FROM node:26.13.0-bookworm-slim AS manifests
WORKDIR /app
COPY package*.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/

FROM manifests AS build
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM manifests AS production
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/apps/web/src/cities.json ./apps/web/src/
COPY --from=build /app/packages/contracts/src ./packages/contracts/src
COPY --from=build /app/packages/db/src ./packages/db/src
COPY --from=build /app/packages/db/migrations ./packages/db/migrations
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/evals/intents.ts ./evals/
USER node
RUN node --input-type=module -e "import '@twiggy/db'; import '@twiggy/contracts/commerce'; import 'csv-parse/sync'; import 'fflate'; import './evals/intents.ts';" \
    && test -s dist/main.js && test -s apps/web/dist/index.html && test -s packages/db/migrations/007_bearer_expiry.sql
EXPOSE 8080
CMD ["node", "dist/main.js", "--production"]
