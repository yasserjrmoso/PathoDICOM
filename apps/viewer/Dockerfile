# Build context: repository root (needs the pnpm workspace files)
FROM node:26-alpine AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/viewer/package.json apps/viewer/
RUN pnpm install --frozen-lockfile

COPY apps/viewer apps/viewer
RUN pnpm --filter viewer build

FROM nginx:1.29-alpine
COPY apps/viewer/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/viewer/dist /usr/share/nginx/html
EXPOSE 443
