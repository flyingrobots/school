// Where a container that a test starts with `docker run` reaches the scratch Postgres
// (flyingrobots/school#494). The platform and the network are passed in, never read here.

/** The `docker run` network arguments, and the libpq settings for `database` on the server `url` names. */
export type DockerConnection = { network: string[]; env: Record<string, string> };

/**
 * On Linux (CI) the container shares the host's network; on a Mac it reaches the host by name; in
 * the devcontainer, `network` is the compose network the scratch server is on, reached by its name.
 */
export function dockerConnection(url: string, database: string, platform: string, network?: string): DockerConnection {
  void url; void database; void platform; void network;
  throw new Error("not implemented: dockerConnection (flyingrobots/school#494)");
}
