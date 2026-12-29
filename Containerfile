# Cargo app image: API + customer, driver and admin web apps.
# Build:  podman build -t cargo-app:local .
# Run:    see compose.yaml (app + MongoDB).

# --- Build stage: install all dependencies and compile TypeScript. ---
FROM docker.io/library/node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY backend/validation/package.json backend/validation/
COPY backend/api/package.json backend/api/
RUN npm ci

COPY backend backend
COPY frontend frontend
RUN npm run build

# --- Run stage: production dependencies, built API and static frontend. ---
FROM docker.io/library/node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY backend/validation/package.json backend/validation/
COPY backend/api/package.json backend/api/
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/backend/validation/dist backend/validation/dist
COPY --from=build /app/backend/api/dist backend/api/dist
COPY --from=build /app/frontend frontend

USER node
EXPOSE 3000
CMD ["node", "backend/api/dist/main.js"]
