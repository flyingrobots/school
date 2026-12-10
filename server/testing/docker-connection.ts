// Where a container that a test starts with `docker run` reaches the scratch Postgres
// (flyingrobots/school#494). The platform and the network are passed in, never read here.

/** The `docker run` network arguments, and the libpq settings for `database` on the server `url` names. */
export type DockerConnection = { network: string[]; env: Record<string, string> };

/**
 * On Linux (CI) the container shares the host's network; on a Mac it reaches the host by name; in
 * the devcontainer, `network` is the compose network the scratch server is on, reached by its name.
 */
export function dockerConnection(url: string, database: string, platform: string, network?: string): DockerConnection {
  if (network === "") throw new Error("SCHOOL_TEST_DOCKER_NETWORK is empty: name a Docker network, or unset it");
  const u = new URL(url);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  const linux = platform === "linux";
  const args = network !== undefined ? [`--network=${network}`]
    : linux ? ["--network=host"] : ["--add-host=host.docker.internal:host-gateway"];
  return {
    network: args,
    env: {
      PGHOST: network === undefined && loopback && !linux ? "host.docker.internal" : u.hostname,
      PGPORT: u.port || "5432",
      PGUSER: decodeURIComponent(u.username),
      PGPASSWORD: decodeURIComponent(u.password),
      PGDATABASE: database,
    },
  };
}

/**
 * Where a test makes a directory that a container it starts will mount: SCHOOL_TEST_DOCKER_TMPDIR,
 * a path the Docker daemon sees as the test does (the devcontainer's), else `fallback` (the
 * process's own temporary directory, which CI's and a Mac's daemon see). `env` is passed in.
 */
export function dockerScratchRoot(env: Record<string, string | undefined>, fallback: string): string {
  const root = env.SCHOOL_TEST_DOCKER_TMPDIR;
  if (root === "") throw new Error("SCHOOL_TEST_DOCKER_TMPDIR is empty: name a directory the Docker daemon sees, or unset it");
  return root ?? fallback;
}
