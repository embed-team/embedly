FROM node:24-trixie AS base
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.10.0 --activate
RUN curl -fsSL https://moonrepo.dev/install/moon.sh | bash -s -- 2.5.5
ENV PATH="/root/.moon/bin:$PATH" \
    MOON_TOOLCHAIN_FORCE_GLOBALS=true \
    pnpm_config_store_dir=/pnpm/store

FROM base AS skeleton

COPY . .
RUN moon docker scaffold bot

FROM base AS build

COPY --from=skeleton /app/.moon/docker/configs .

RUN --mount=type=cache,id=embedly-pnpm,target=/pnpm/store moon docker setup

COPY --from=skeleton /app/.moon/docker/sources .

RUN moon run bot:build

RUN --mount=type=cache,id=embedly-pnpm,target=/pnpm/store moon docker prune

FROM node:24-trixie-slim AS start
WORKDIR /app

COPY --from=build /app /app

CMD ["node", "apps/bot/dist/main.mjs"]
