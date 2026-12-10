// The browser tests' Chrome seam (flyingrobots/school#494): CI keeps Google Chrome, and the
// devcontainer names its Chromium. Oracle: the issue's section 2b.
import { expect, test } from "bun:test"
import { chromeOptions } from "./chrome.ts"

test("with SCHOOL_TEST_CHROME unset, a test launches Google Chrome, as CI does", () => {
  expect(chromeOptions({})).toEqual({ channel: "chrome" })
})

test("with SCHOOL_TEST_CHROME set, a test launches that executable and no channel", () => {
  expect(chromeOptions({ SCHOOL_TEST_CHROME: "/usr/bin/chromium" })).toEqual({
    executablePath: "/usr/bin/chromium",
  })
})

test("a test's own launch options are kept beside the browser", () => {
  const args = ["--host-resolver-rules=MAP school.test 127.0.0.1"]
  expect(chromeOptions({}, { args })).toEqual({ channel: "chrome", args })
  expect(
    chromeOptions({ SCHOOL_TEST_CHROME: "/usr/bin/chromium" }, { args })
  ).toEqual({ executablePath: "/usr/bin/chromium", args })
})

test("an empty SCHOOL_TEST_CHROME is refused, not read as Google Chrome", () => {
  expect(() => chromeOptions({ SCHOOL_TEST_CHROME: "" })).toThrow(
    "SCHOOL_TEST_CHROME"
  )
})
