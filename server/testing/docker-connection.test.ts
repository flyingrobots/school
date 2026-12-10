// Where the backup tests' `docker run` reaches the scratch Postgres (flyingrobots/school#494).
// Oracle: the backup tests' former rule (CI on Linux shares the host's network; a Mac reaches the host
// as host.docker.internal) and the issue's section 2b (the devcontainer names its compose network).
import { expect, test } from "bun:test";
import { dockerConnection, dockerScratchRoot } from "./docker-connection.ts";

const settings = { PGPORT: "5432", PGUSER: "postgres", PGPASSWORD: "p@ss", PGDATABASE: "d1" };

test("on Linux with no network named, the container shares the host's network and the URL's host", () => {
  expect(dockerConnection("postgres://postgres:p%40ss@127.0.0.1:5432/postgres", "d1", "linux"))
    .toEqual({ network: ["--network=host"], env: { PGHOST: "127.0.0.1", ...settings } });
});

test("on a Mac, a server on the loopback is reached as host.docker.internal", () => {
  expect(dockerConnection("postgres://postgres:p%40ss@localhost:5432/postgres", "d1", "darwin"))
    .toEqual({ network: ["--add-host=host.docker.internal:host-gateway"], env: { PGHOST: "host.docker.internal", ...settings } });
});

test("with a network named, the container joins it and reaches the server by the URL's host, on any platform", () => {
  for (const platform of ["linux", "darwin"]) {
    expect(dockerConnection("postgres://postgres:p%40ss@postgres:5432/postgres", "d1", platform, "school-test-1a2b3c4d_default"))
      .toEqual({ network: ["--network=school-test-1a2b3c4d_default"], env: { PGHOST: "postgres", ...settings } });
  }
});

test("a URL with no port reaches 5432", () => {
  expect(dockerConnection("postgres://postgres:p%40ss@postgres/postgres", "d1", "linux", "n").env.PGPORT).toBe("5432");
});

test("an empty network name is refused, not read as none", () => {
  expect(() => dockerConnection("postgres://postgres:p%40ss@postgres:5432/postgres", "d1", "linux", "")).toThrow("SCHOOL_TEST_DOCKER_NETWORK");
});

test("a directory a container mounts is made under SCHOOL_TEST_DOCKER_TMPDIR when it is set, else the fallback", () => {
  expect(dockerScratchRoot({ SCHOOL_TEST_DOCKER_TMPDIR: "/private/tmp/school-test-1" }, "/tmp")).toBe("/private/tmp/school-test-1");
  expect(dockerScratchRoot({}, "/tmp")).toBe("/tmp");
});

test("an empty SCHOOL_TEST_DOCKER_TMPDIR is refused, not read as unset", () => {
  expect(() => dockerScratchRoot({ SCHOOL_TEST_DOCKER_TMPDIR: "" }, "/tmp")).toThrow("SCHOOL_TEST_DOCKER_TMPDIR");
});
