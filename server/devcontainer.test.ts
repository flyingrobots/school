// The devcontainer and its test Postgres (flyingrobots/school#494) are CI's environment on the
// maintainer's machine: these hold them to CI's pins and to the wiring the tests read. Oracle: CI's
// workflow (.github/workflows/test.yml), server/compose.yaml and server/Dockerfile, and the issue's
// section 2b.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
type Service = {
  image?: string; build?: { context: string; dockerfile: string }; environment?: Record<string, string>;
  volumes?: (string | { type: string; source: string; target: string })[]; tmpfs?: string[]; command?: string[];
  depends_on?: Record<string, { condition: string }>;
};
type Compose = { services: Record<string, Service>; volumes?: Record<string, unknown> };
const dev = () => (Bun.YAML.parse(read(".devcontainer/compose.yaml")) as Compose).services;
const ci = Bun.YAML.parse(read(".github/workflows/test.yml")) as {
  jobs: { test: { services: { postgres: { image: string } }; steps: { uses?: string; with?: Record<string, string> }[] } };
};
const WS = "${SCHOOL_WORKSPACE}";

test("the test Postgres is CI's image, by the same digest as server/compose.yaml's", () => {
  const image = ci.jobs.test.services.postgres.image;
  expect(image).toMatch(/^postgres:[\d.]+@sha256:[0-9a-f]{64}$/);
  expect(dev().postgres!.image).toBe(image);
  const app = (Bun.YAML.parse(read("server/compose.yaml")) as Compose).services.postgres!.image;
  expect(app).toBe(image);
});

test("the dev image's Bun is CI's version and the server image's", () => {
  const version = ci.jobs.test.steps.find((s) => s.uses?.startsWith("oven-sh/setup-bun"))!.with!["bun-version"];
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(read("server/Dockerfile")).toContain(`FROM oven/bun:${version} AS bun`);
  expect(read(".devcontainer/Dockerfile")).toContain(`FROM oven/bun:${version} AS bun`);
});

test("the test Postgres keeps its data in memory, in no volume, and is disposable", () => {
  const pg = dev().postgres!;
  expect(pg.volumes).toBeUndefined();
  expect(pg.tmpfs).toContain("/var/lib/postgresql");
  expect(pg.command).toEqual(expect.arrayContaining(["fsync=off"]));
});

test("dev's SCHOOL_TEST_POSTGRES_URL is the test Postgres's superuser, by its service name", () => {
  const { dev: d, postgres } = dev();
  const url = new URL(d!.environment!.SCHOOL_TEST_POSTGRES_URL!);
  expect([url.protocol, url.hostname, url.port, url.username, url.pathname]).toEqual(["postgres:", "postgres", "5432", "postgres", "/postgres"]);
  expect(decodeURIComponent(url.password)).toBe(postgres!.environment!.POSTGRES_PASSWORD!);
  expect(d!.depends_on).toEqual({ postgres: { condition: "service_healthy" } });
});

test("dev mounts the workspace at the host's own path, so a sibling docker run can mount its files", () => {
  const ws = dev().dev!.volumes!.find((v) => typeof v === "object" && v.type === "bind" && v.target === WS);
  expect(ws).toEqual({ type: "bind", source: WS, target: WS });
});

test("dev keeps each package folder in a named volume, so the host's installs are never touched", () => {
  const named = dev().dev!.volumes!.filter((v): v is { type: string; source: string; target: string } => typeof v === "object" && v.type === "volume");
  expect(named.map((v) => v.target).sort()).toEqual([`${WS}/host/node_modules`, `${WS}/server/node_modules`, `${WS}/web/node_modules`]);
  const declared = Object.keys((Bun.YAML.parse(read(".devcontainer/compose.yaml")) as Compose).volumes ?? {});
  for (const v of named) expect(declared).toContain(v.source);
});

test("dev names the seams the tests read: Chromium, the compose network, a daemon-visible scratch directory and UTC", () => {
  const d = dev().dev!;
  const env = d.environment!;
  expect(env.SCHOOL_TEST_CHROME).toBe("/usr/bin/chromium");
  expect(env.SCHOOL_TEST_DOCKER_NETWORK).toBe("${COMPOSE_PROJECT_NAME}_default");
  const networks = (Bun.YAML.parse(read(".devcontainer/compose.yaml")) as { networks?: { default?: { name?: string } } }).networks;
  expect(networks?.default?.name).toBe(env.SCHOOL_TEST_DOCKER_NETWORK);
  // TMPDIR is the container's own /tmp: a bind mount on a Mac ignores file modes, and a test that
  // makes a file unreadable must find it so. Only a directory a sibling docker run mounts goes in
  // SCHOOL_TEST_DOCKER_TMPDIR: outside the checkout (School refuses a course store inside the
  // framework) and at the host's own path.
  expect(env.TMPDIR).toBeUndefined();
  expect(env.SCHOOL_TEST_DOCKER_TMPDIR).toBe("${SCHOOL_TMP}");
  expect(d.volumes).toContainEqual({ type: "bind", source: "${SCHOOL_TMP}", target: "${SCHOOL_TMP}" });
  expect(env.TZ).toBe("UTC");
});

test("devcontainer.json opens dev from that compose file, at the host's own path, after init.sh", () => {
  const json = JSON.parse(read(".devcontainer/devcontainer.json")) as Record<string, unknown>;
  expect(json).toMatchObject({
    dockerComposeFile: "compose.yaml", service: "dev", workspaceFolder: "${localWorkspaceFolder}",
    initializeCommand: '.devcontainer/init.sh "${localWorkspaceFolder}"',
  });
});

test("init.sh's output is never committed", () => {
  const ignored = read(".gitignore").split("\n").map((l) => l.trim());
  expect(ignored).toContain(".devcontainer/.env");
});
