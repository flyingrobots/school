# The dev image (flyingrobots/school#494): CI's tools at CI's versions. Bun is copied from the
# official image at the version CI and server/Dockerfile pin (server/devcontainer.test.ts checks).
FROM oven/bun:1.4.4 AS bun
FROM docker:29-cli AS docker

# Node and npm for web/ (npm ci, tsc, eslint, prettier); Debian, for its arm64 Chromium.
FROM node:24-bookworm-slim
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx
# The Docker CLI only: the backup tests' `docker run` talks to the host's daemon through its socket.
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
# git for the tests that read history; Chromium for the browser tests (SCHOOL_TEST_CHROME);
# fonts so pages lay out as they do in Chrome on CI.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends git ca-certificates chromium fonts-dejavu-core \
  && rm -rf /var/lib/apt/lists/*
COPY entrypoint.sh /usr/local/bin/school-dev-entrypoint
ENTRYPOINT ["school-dev-entrypoint"]
