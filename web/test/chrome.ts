// How the browser tests launch Chrome (flyingrobots/school#494). CI and a Mac use Google Chrome
// (`channel: "chrome"`); the devcontainer has no Google Chrome, which ships no arm64 Linux build, so
// it names its Chromium in SCHOOL_TEST_CHROME. The environment is passed in, never read here.
import type { LaunchOptions } from "playwright-core"

/** The launch options for `chromium.launch`: `extra`, plus the browser `env` names. */
export function chromeOptions(
  env: Record<string, string | undefined>,
  extra: LaunchOptions = {}
): LaunchOptions {
  void env
  void extra
  throw new Error("not implemented: chromeOptions (flyingrobots/school#494)")
}
