// How the browser tests launch Chrome (flyingrobots/school#494). CI and a Mac use Google Chrome
// (`channel: "chrome"`); the devcontainer has no Google Chrome, which ships no arm64 Linux build, so
// it names its Chromium in SCHOOL_TEST_CHROME. The environment is passed in, never read here.
import type { LaunchOptions } from "playwright-core"

/** The launch options for `chromium.launch`: `extra`, plus the browser `env` names. */
export function chromeOptions(
  env: Record<string, string | undefined>,
  extra: LaunchOptions = {}
): LaunchOptions {
  const path = env.SCHOOL_TEST_CHROME
  if (path === undefined) return { channel: "chrome", ...extra }
  if (path === "")
    throw new Error(
      "SCHOOL_TEST_CHROME is empty: name a Chrome or Chromium executable, or unset it for Google Chrome"
    )
  return { executablePath: path, ...extra }
}
