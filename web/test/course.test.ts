// The course page (flyingrobots/school#40), driven in Chrome against the Vite dev server, with the
// page's /api requests answered by a real School server over real course folders.
// Oracles are the issue's acceptance items: the progress shown matches GET /api/courses/:c, in
// words ("1 of 2 quizzes answered correctly"), never a percentage or a score; a course with no
// lessons and an unreadable course each show a clear state; loading shows Skeleton and Spinner.
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright-core"
import { chromeOptions } from "./chrome.ts"
import { createServer, type ViteDevServer } from "vite"

import { openDatabase } from "../../server/adapters/database.ts"
import { postgresRecord } from "../../server/adapters/postgres.ts"
import type { Block } from "../../server/core/model.ts"
import {
  startSchool,
  timeout,
  type Started,
} from "../../server/testing/processes.ts"
import { openLesson } from "../../server/testing/lessons.ts"
import { heldIntro, opacities, pressJ, stops } from "./intro.ts"
import { close } from "./routes.ts"
import { warm } from "./vite.ts"

setDefaultTimeout(30_000)

const web = join(import.meta.dir, "..")

let vite: ViteDevServer
let school: Started
let browser: Browser
let base = ""
let root = ""

const quiz = (id: string) => ({
  type: "quiz",
  id,
  q: `Question ${id}?`,
  why: "Because.",
  choices: [
    { id: "wrong", text: "Wrong one", correct: false },
    { id: "right", text: "Right one", correct: true },
  ],
})
const lesson = (id: string, title: string, quizzes: string[]) =>
  JSON.stringify({
    type: "page",
    id,
    title,
    subtitle: `About ${title.toLowerCase()}`,
    children: quizzes.map(quiz),
  })

// The school skill's worked example (flyingrobots/school#193), and what its course.json declares.
const example = join(web, "..", ".agents", "skills", "school", "example")
const declared: {
  title: string
  summary: string
  author: string
  license: string
} = JSON.parse(readFileSync(join(example, "course.json"), "utf8"))
const torn = {
  title: "Torn pages",
  summary: "A course whose lessons cannot be read.",
  author: "A tester",
  license: "MIT OR Apache-2.0",
}

// wordy: a long author and a long SPDX OR chain, which must not widen a phone's page. markup: an
// untrusted course whose summary and author are markup-like strings (flyingrobots/school#277).
const wordy = {
  title: "Wordy",
  summary: "A course with long words.",
  author:
    "Dr. Wolfeschlegelsteinhausenbergerdorff-Extraordinarily-Long-Surname and the Committee of Unbroken-Hyphenated-Collaborators",
  license:
    "MIT OR Apache-2.0 OR BSD-2-Clause OR BSD-3-Clause OR ISC OR MPL-2.0 OR Unlicense OR CC0-1.0 OR Zlib OR 0BSD",
}
const markup = {
  title: "Markup",
  summary: "<img src=x onerror=\"window.__fired = 'summary'\">",
  author: "<img src=x onerror=\"window.__fired = 'author'\"><b>Bold</b>",
  license: "MIT",
}

// The course whose lessons say how they are holding (flyingrobots/school#221).
const HOUR = 3600_000
const DAY = 24 * HOUR
const page = (id: string, title: string, quizzes: string[]): Block => ({
  type: "page",
  id,
  title,
  subtitle: `About ${title.toLowerCase()}`,
  children: quizzes.map((q): Block => ({ ...quiz(q), type: "quiz" })),
})
const each = page("each", "Each", ["m1", "m2", "m3", "m4"])
const fresh = page("fresh", "Fresh", ["f1", "f2"])
const none = page("none", "None", [])

type CourseJson = {
  name: string
  reference: string[]
  lessons: {
    id: string
    title: string
    quizzes: number
    answeredCorrectly: number
  }[]
}

beforeAll(
  async () => {
    root = mkdtempSync(join(tmpdir(), "school-course-page-"))
    // aion: three lessons, with progress in two of them and no quizzes in the third.
    mkdirSync(join(root, "aion", "lessons"), { recursive: true })
    mkdirSync(join(root, "aion", "reference"), { recursive: true })
    writeFileSync(
      join(root, "aion", "lessons", "0001.json"),
      lesson("l1", "Orbits", ["q1", "q2"])
    )
    writeFileSync(
      join(root, "aion", "lessons", "0002.json"),
      lesson("l2", "Tides", ["q3", "q4", "q5"])
    )
    writeFileSync(
      join(root, "aion", "lessons", "0003.json"),
      lesson("l3", "Reading", [])
    )
    writeFileSync(
      join(root, "aion", "reference", "glossary.html"),
      "<p>Glossary</p>"
    )
    // empty: a course with no lessons directory at all, which the server lists as no lessons.
    mkdirSync(join(root, "empty"), { recursive: true })
    // broken: lessons that never validated, which the server reports as data beside the course's
    // reference documents (flyingrobots/school#115).
    mkdirSync(join(root, "broken", "lessons"), { recursive: true })
    mkdirSync(join(root, "broken", "reference"), { recursive: true })
    writeFileSync(join(root, "broken", "reference", "kept.html"), "<p>kept</p>")
    writeFileSync(
      join(root, "broken", "lessons", "0001.json"),
      JSON.stringify({
        type: "page",
        id: "b1",
        title: "B",
        subtitle: "",
        children: [{ ref: "missing" }],
      })
    )

    // guest: an untrusted course (flyingrobots/school#210), with one lesson.
    mkdirSync(join(root, "guest", "lessons"), { recursive: true })
    writeFileSync(
      join(root, "guest", "lessons", "0001.json"),
      lesson("g1", "Visiting", ["q1"])
    )

    // torn: lessons that cannot be read, beside a course.json that declares a summary, an author
    // and a license, which the API still gives (flyingrobots/school#277).
    mkdirSync(join(root, "torn", "lessons"), { recursive: true })
    writeFileSync(join(root, "torn", "course.json"), JSON.stringify(torn))
    writeFileSync(join(root, "torn", "lessons", "0001.json"), "{ not json")

    for (const [name, json] of [
      ["wordy", wordy],
      ["markup", markup],
    ] as const) {
      mkdirSync(join(root, name, "lessons"), { recursive: true })
      writeFileSync(join(root, name, "course.json"), JSON.stringify(json))
      writeFileSync(
        join(root, name, "lessons", "0001.json"),
        lesson(name[0] + "1", "Only", ["q1"])
      )
    }

    // hold: how each lesson is holding (RFC 5 §4.1, Table 4.5; flyingrobots/school#221), each answer
    // a first try in an encounter of its own, relative to now. In "each": m1 is never answered; m2
    // is wrong an hour ago, so due review's weak rule still holds it (settling); m3 is clean two
    // days ago, stability one day, so strength 0.25 now (faded); m4 is clean an hour ago, strength
    // about 0.97 (holding). "fresh" has two quizzes, neither answered; "none" has no quizzes.
    mkdirSync(join(root, "hold", "lessons"), { recursive: true })
    for (const [file, page] of [
      ["0001.json", each],
      ["0002.json", fresh],
      ["0003.json", none],
    ] as const)
      writeFileSync(join(root, "hold", "lessons", file), JSON.stringify(page))
    {
      const db = await openDatabase({
        driver: "pglite",
        dir: join(root, "record"),
      })
      const r = postgresRecord(db.sql)
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
      for (const [blockId, choiceId, ms] of [
        ["m2", "wrong", HOUR],
        ["m3", "right", 2 * DAY],
        ["m4", "right", HOUR],
      ] as const) {
        const e = await r.openEncounter({
          course: "hold",
          lesson: "each",
          page: each,
          now: ago(ms + 1000),
          aidTracking: 1,
        })
        await r.submit(
          {
            submissionId: crypto.randomUUID(),
            encounterId: e.id,
            blockId,
            choiceId,
            ms: 10,
          },
          ago(ms)
        )
      }
      await db.close()
    }

    // The helper chooses the port (flyingrobots/school#82). `example` is the school skill's
    // worked example, which declares a summary, an author and a license (flyingrobots/school#277).
    school = await startSchool({
      ...process.env,
      SCHOOL_COURSES: [
        ...["aion", "empty", "broken", "torn", "wordy", "hold"].map(
          (c) => `${c}=${join(root, c)}`
        ),
        `example=${example}`,
      ].join(","),
      SCHOOL_UNTRUSTED_COURSES: `guest=${join(root, "guest")},markup=${join(root, "markup")}`,
      SCHOOL_STATE: join(root, "state"),
      SCHOOL_DATABASE_URL: `pglite:${join(root, "record")}`,
      SCHOOL_WEB: join(root, "no-web"),
      HOST: "127.0.0.1",
    })

    // Progress, recorded the way the lesson page records it: l1 has q1 right (after a wrong try),
    // l2 has q3 and q4 right and q5 wrong.
    const answer = async (lessonId: string, picks: [string, string][]) => {
      const opened = await (
        await openLesson(school.url, "aion", lessonId)
      ).json()
      for (const [blockId, choiceId] of picks) {
        const r = await fetch(`${school.url}/api/answer`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            submissionId: crypto.randomUUID(),
            encounterId: opened.encounterId,
            blockId,
            choiceId,
            ms: 10,
          }),
        })
        expect(r.status).toBe(200)
      }
    }
    await answer("l1", [
      ["q1", "wrong"],
      ["q1", "right"],
    ])
    await answer("l2", [
      ["q3", "right"],
      ["q4", "right"],
      ["q5", "wrong"],
    ])

    vite = await createServer({
      root: web,
      configFile: join(web, "vite.config.ts"),
      logLevel: "silent",
      server: { host: "127.0.0.1", port: 0 },
    })
    await vite.listen()
    base = vite.resolvedUrls!.local[0]!.replace(/\/$/, "")
    browser = await chromium.launch(chromeOptions(process.env))
    await warm(browser, base)
  },
  timeout(1) + 50_000
)

afterAll(async () => {
  await browser?.close()
  await vite?.close()
  school?.proc.kill()
  await school?.proc.exited
  if (root) rmSync(root, { recursive: true, force: true })
})

/** A browser context whose /api requests reach the School server. */
async function context(
  viewport = { width: 1280, height: 900 },
  colorScheme: "light" | "dark" = "light"
): Promise<BrowserContext> {
  const c = await browser.newContext({ viewport, colorScheme })
  await c.route(/\/api\//, async (route) => {
    const u = new URL(route.request().url())
    await route.fulfill({
      response: await route.fetch({ url: school.url + u.pathname + u.search }),
    })
  })
  return c
}

async function open(path: string, c?: BrowserContext): Promise<Page> {
  const p = await (c ?? (await context())).newPage()
  p.setDefaultTimeout(5_000)
  await p.goto(base + path)
  await p.getByRole("heading", { level: 1 }).waitFor()
  return p
}

const main = (p: Page) => p.locator("[data-nav-region=main]")
const lessons = (p: Page) => main(p).locator("[data-lesson]")
const api = async (course: string): Promise<CourseJson> =>
  (await fetch(`${school.url}/api/courses/${course}`)).json()

const words = (l: { quizzes: number; answeredCorrectly: number }) =>
  l.quizzes === 0
    ? "No quizzes"
    : `${l.answeredCorrectly} of ${l.quizzes} ${l.quizzes === 1 ? "quiz" : "quizzes"} answered correctly`

describe("a course with lessons", () => {
  test("the browser title names the course", async () => {
    const p = await open("/courses/aion")
    expect(await p.title()).toBe("aion · School")
    await close(p.context())
  })

  test("lists every lesson, in order, with its progress in words, matching the API", async () => {
    const expected = await api("aion")
    expect(
      expected.lessons.map((l) => [l.id, l.quizzes, l.answeredCorrectly])
    ).toEqual([
      ["l1", 2, 1],
      ["l2", 3, 2],
      ["l3", 0, 0],
    ])
    const p = await open("/courses/aion")
    expect(await p.getByRole("heading", { level: 1 }).textContent()).toBe(
      "aion"
    )
    await lessons(p).first().waitFor()
    expect(await lessons(p).count()).toBe(expected.lessons.length)
    for (const [i, l] of expected.lessons.entries()) {
      const item = lessons(p).nth(i)
      expect(await item.getAttribute("data-lesson")).toBe(l.id)
      const text = await item.textContent()
      expect(text).toContain(l.title)
      expect(text).toContain(words(l))
    }
    await close(p.context())
  })

  test("shows no percentage, letter or score", async () => {
    const p = await open("/courses/aion")
    await lessons(p).first().waitFor()
    const text = (await main(p).textContent()) ?? ""
    expect(text).not.toMatch(/%|\bscore|\bgrade\b|\d+\s*\/\s*\d+/i)
    expect(
      await main(p).locator("[role=progressbar], [data-slot=progress]").count()
    ).toBe(0)
    await close(p.context())
  })

  test("each lesson links to its lesson page, routed on the client", async () => {
    const p = await open("/courses/aion")
    await lessons(p).first().waitFor()
    const links = main(p).getByRole("link", { name: /Tides/ })
    expect(await links.getAttribute("href")).toBe("/courses/aion/lessons/l2")
    await p.evaluate(
      () => ((window as unknown as { marker: number }).marker = 1)
    )
    await links.click()
    await p.waitForURL(base + "/courses/aion/lessons/l2")
    expect(
      await p.evaluate(() => (window as unknown as { marker?: number }).marker)
    ).toBe(1)
    await close(p.context())
  })

  test("the lessons are reachable with j and k, and Enter opens one", async () => {
    const p = await open("/courses/aion")
    await lessons(p).first().waitFor()
    const hrefs = await main(p)
      .locator("[data-nav]")
      .evaluateAll((els) => els.map((e) => e.getAttribute("href")))
    const first = hrefs.indexOf("/courses/aion/lessons/l1")
    expect(first).toBeGreaterThanOrEqual(0)
    for (let i = 0; i <= first; i++) await p.keyboard.press("j")
    expect(
      await p.evaluate(() => document.activeElement?.getAttribute("href"))
    ).toBe("/courses/aion/lessons/l1")
    await p.keyboard.press("j")
    expect(
      await p.evaluate(() => document.activeElement?.getAttribute("href"))
    ).toBe("/courses/aion/lessons/l2")
    await p.keyboard.press("Enter")
    await p.waitForURL(base + "/courses/aion/lessons/l2")
    await close(p.context())
  })

  // flyingrobots/school#114: j pressed while the lessons fade in reaches each of them, in order.
  test("j pressed during the intro reaches every focus stop in order", async () => {
    const p = await heldIntro(await context(), base + "/courses/aion", (p) =>
      lessons(p).last().waitFor({ state: "attached" })
    )
    // The intro is under way: no lesson has started to fade in.
    expect(await opacities(p, "[data-lesson]")).toEqual(["0", "0", "0"])
    const all = await stops(p)
    expect(all.slice(-5)).toEqual([
      "/",
      "/courses/aion/reference",
      "/courses/aion/lessons/l1",
      "/courses/aion/lessons/l2",
      "/courses/aion/lessons/l3",
    ])
    expect(await pressJ(p, all.length)).toEqual(all)
    // Still the intro's start; once time runs, it finishes with every lesson shown.
    expect(await opacities(p, "[data-lesson]")).toEqual(["0", "0", "0"])
    await p.clock.resume()
    await p.waitForFunction(() =>
      [...document.querySelectorAll("[data-lesson]")].every(
        (e) => getComputedStyle(e).opacity === "1"
      )
    )
    await close(p.context())
  })

  test("links to the course's reference when it has reference documents", async () => {
    const p = await open("/courses/aion")
    await lessons(p).first().waitFor()
    expect(
      await main(p)
        .getByRole("link", { name: /Reference/ })
        .getAttribute("href")
    ).toBe("/courses/aion/reference")
    await close(p.context())
  })

  test("uses the width: one column on a phone, several on a wide screen", async () => {
    const columns = async (viewport: { width: number; height: number }) => {
      const p = await open("/courses/aion", await context(viewport))
      await lessons(p).first().waitFor()
      const xs = await lessons(p).evaluateAll((els) =>
        els.map((e) => Math.round(e.getBoundingClientRect().left))
      )
      await close(p.context())
      return new Set(xs).size
    }
    expect(await columns({ width: 390, height: 844 })).toBe(1)
    expect(await columns({ width: 1920, height: 1080 })).toBe(3)
  })
})

describe("states", () => {
  test("while the course loads, it shows Skeletons and a Spinner, then the lessons", async () => {
    // The course's reply is held until the test opens the gate, so the loading state is there by
    // construction; waiting for the request to reach the gate proves the route holds it
    // (flyingrobots/school#354).
    const c = await context()
    let reached!: () => void
    const atGate = new Promise<void>((r) => (reached = r))
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    await c.route(/\/api\/courses\/aion$/, async (route) => {
      reached()
      await held
      await route.fallback()
    })
    const p = await open("/courses/aion", c)
    await atGate
    await main(p).locator("[data-slot=skeleton]").first().waitFor()
    expect(
      await main(p).locator("[data-slot=spinner], [role=status]").count()
    ).toBeGreaterThan(0)
    expect(await lessons(p).count()).toBe(0)
    release()
    await lessons(p).first().waitFor()
    expect(await main(p).locator("[data-slot=skeleton]").count()).toBe(0)
    await close(c)
  })

  test("a course with no lessons says so", async () => {
    expect((await api("empty")).lessons).toEqual([])
    const p = await open("/courses/empty")
    const empty = main(p).locator("[data-slot=empty]")
    await empty.waitFor()
    expect(await empty.textContent()).toContain("No lessons yet")
    expect(await lessons(p).count()).toBe(0)
    expect(await main(p).locator("[data-slot=skeleton]").count()).toBe(0)
    await close(p.context())
  })

  test("an unreadable course says it could not be read, with the server's reason", async () => {
    // The lesson error is data in a 200, beside the reference documents (flyingrobots/school#115).
    const r = await fetch(`${school.url}/api/courses/broken`)
    expect(r.status).toBe(200)
    const body = await r.json()
    expect(body.lessons).toBeNull()
    const reason = body.lessonsError as string
    expect(reason).toContain('unknown ref "missing"')
    const p = await open("/courses/broken")
    const alert = main(p).getByRole("alert")
    await alert.waitFor()
    const text = await alert.textContent()
    expect(text).toContain("This course could not be read")
    expect(text).toContain(reason)
    expect(await lessons(p).count()).toBe(0)
    expect(await main(p).locator("[data-slot=skeleton]").count()).toBe(0)
    await close(p.context())
  })

  test("an unreadable course still offers its reference documents", async () => {
    const p = await open("/courses/broken")
    await main(p).getByRole("alert").waitFor()
    const button = main(p).getByRole("link", { name: "Reference" })
    expect(await button.getAttribute("href")).toBe("/courses/broken/reference")
    await close(p.context())
  })

  test("a course that does not exist says so", async () => {
    expect((await fetch(`${school.url}/api/courses/nowhere`)).status).toBe(404)
    const p = await open("/courses/nowhere")
    const empty = main(p).locator("[data-slot=empty]")
    await empty.waitFor()
    expect(await empty.textContent()).toContain(
      "There is no course called nowhere"
    )
    await close(p.context())
  })

  test("a server that cannot be reached is reported, not shown as loading forever", async () => {
    const c = await context()
    await c.route(/\/api\/courses\/aion$/, (route) =>
      route.abort("connectionrefused")
    )
    const p = await open("/courses/aion", c)
    const alert = main(p).getByRole("alert")
    await alert.waitFor()
    expect(await alert.textContent()).toContain(
      "This course could not be loaded"
    )
    expect(await main(p).locator("[data-slot=skeleton]").count()).toBe(0)
    await close(c)
  })

  test("Try again asks the server again and shows the lessons once it answers", async () => {
    const c = await context()
    let refuse = true
    await c.route(/\/api\/courses\/aion$/, (route) =>
      refuse ? route.abort("connectionrefused") : route.fallback()
    )
    const p = await open("/courses/aion", c)
    await main(p).getByRole("alert").waitFor()
    refuse = false
    await main(p).getByRole("button", { name: "Try again" }).click()
    await lessons(p).first().waitFor()
    expect(await main(p).getByRole("alert").count()).toBe(0)
    await close(c)
  })
})

// flyingrobots/school#210: an untrusted course says, in a neutral note, that it is in safe mode.
// Oracle: the issue's 2b. The note is the registry's Alert, its colours the theme's card tokens in
// light and in dark, and its words neither alarm nor command.
describe("an untrusted course", () => {
  const note = (p: Page) => main(p).locator("[data-slot=alert][data-trust]")

  test("shows a neutral safe-mode note, as the API reports it untrusted", async () => {
    expect(
      ((await api("guest")) as unknown as { trusted: boolean }).trusted
    ).toBe(false)
    const p = await open("/courses/guest")
    await lessons(p).first().waitFor()
    expect([
      await note(p).count(),
      await note(p).getAttribute("role"),
      (await note(p).textContent())?.trim(),
    ]).toEqual([
      1,
      "note",
      "Shown in safe modeThis course is shown in safe mode: its pages can’t run scripts. Its lessons and quizzes work as usual.",
    ])
    await close(p.context())
  })

  test("a trusted course shows no such note", async () => {
    const p = await open("/courses/aion")
    await lessons(p).first().waitFor()
    expect(await note(p).count()).toBe(0)
    await close(p.context())
  })

  test("the note takes the theme's card colours, in light and in dark", async () => {
    const colours = async (colorScheme: "light" | "dark") => {
      const c = await browser.newContext({ colorScheme })
      await c.route(/\/api\//, async (route) => {
        const u = new URL(route.request().url())
        await route.fulfill({
          response: await route.fetch({
            url: school.url + u.pathname + u.search,
          }),
        })
      })
      const p = await open("/courses/guest", c)
      await note(p).waitFor()
      const got = await note(p).evaluate((el) => {
        // The tokens as the browser resolves them, through the same property.
        const probe = document.createElement("div")
        probe.style.backgroundColor = "var(--card)"
        probe.style.color = "var(--card-foreground)"
        document.body.append(probe)
        const want = getComputedStyle(probe)
        const have = getComputedStyle(el)
        const out = {
          background: [have.backgroundColor, want.backgroundColor],
          text: [have.color, want.color],
        }
        probe.remove()
        return out
      })
      await close(c)
      return got
    }
    const light = await colours("light")
    const dark = await colours("dark")
    expect([
      light.background[0] === light.background[1],
      light.text[0] === light.text[1],
      dark.background[0] === dark.background[1],
      dark.text[0] === dark.text[1],
      light.background[0] !== dark.background[0],
    ]).toEqual([true, true, true, true, true])
  })
})

// flyingrobots/school#277: the course page shows what a course's course.json declares about it (its
// summary, author and license, from GET /api/courses/:c), and nothing for what it does not declare.
// Oracle: the issue's 2b and 2d, and the example's own course.json. The author and license are the
// registry's Badge, the summary text in the theme's muted colour, in light and in dark.
describe("a course's declaration", () => {
  const declaration = (p: Page) => main(p).locator("[data-manifest]")
  const part = (p: Page, key: string) =>
    main(p).locator(`[data-manifest=${key}]`)
  const read = async (p: Page) => ({
    summary: (await part(p, "summary").textContent())?.trim(),
    author: (await part(p, "author").textContent())?.trim(),
    license: (await part(p, "license").textContent())?.trim(),
    badges: await main(p)
      .locator("[data-manifest][data-slot=badge]")
      .evaluateAll((els) => els.map((e) => e.getAttribute("data-manifest"))),
  })

  test("the example course shows its summary, author and license, as the API gives them", async () => {
    const reply: { summary: string; author: string; license: string } =
      await api("example")
    expect([reply.summary, reply.author, reply.license]).toEqual([
      declared.summary,
      declared.author,
      declared.license,
    ])
    const p = await open("/courses/example")
    await lessons(p).first().waitFor()
    expect(await read(p)).toEqual({
      summary: declared.summary,
      author: `By ${declared.author}`,
      license: `License: ${declared.license}`,
      badges: ["author", "license"],
    })
    await close(p.context())
  })

  test("a course that declares none of them shows nothing extra", async () => {
    const reply = (await api("aion")) as unknown as Record<string, unknown>
    expect([reply.summary, reply.author, reply.license]).toEqual([
      null,
      null,
      null,
    ])
    const p = await open("/courses/aion")
    await lessons(p).first().waitFor()
    expect(await declaration(p).count()).toBe(0)
    await close(p.context())
  })

  test("a course whose lessons cannot be read still shows its declaration", async () => {
    const p = await open("/courses/torn")
    await main(p).getByText("This course could not be read").waitFor()
    expect(await read(p)).toEqual({
      summary: torn.summary,
      author: `By ${torn.author}`,
      license: `License: ${torn.license}`,
      badges: ["author", "license"],
    })
    await close(p.context())
  })

  test("a long author and a long license chain wrap on a phone: no sideways scroll, full text reachable", async () => {
    const p = await open(
      "/courses/wordy",
      await context({ width: 375, height: 800 })
    )
    await lessons(p).first().waitFor()
    const { scroll, inner } = await p.evaluate(() => ({
      scroll: document.scrollingElement!.scrollWidth,
      inner: innerWidth,
    }))
    expect(scroll).toBeLessThanOrEqual(inner)
    const shown = await read(p)
    expect([shown.author, shown.license]).toEqual([
      `By ${wordy.author}`,
      `License: ${wordy.license}`,
    ])
    // Reachable: each badge sits inside the viewport and shows its whole text (no clipping).
    for (const key of ["author", "license"]) {
      const box = await part(p, key).evaluate((el) => {
        const r = el.getBoundingClientRect()
        return {
          right: r.right,
          clipped: el.scrollWidth > el.clientWidth,
        }
      })
      expect(box.right).toBeLessThanOrEqual(375)
      expect(box.clipped).toBe(false)
    }
    await close(p.context())
  })

  test("the summary and badges take the theme's colours, in light and in dark", async () => {
    const colours = async (colorScheme: "light" | "dark") => {
      const c = await browser.newContext({ colorScheme })
      await c.route(/\/api\//, async (route) => {
        const u = new URL(route.request().url())
        await route.fulfill({
          response: await route.fetch({
            url: school.url + u.pathname + u.search,
          }),
        })
      })
      const p = await open("/courses/example", c)
      await part(p, "license").waitFor()
      const got = await main(p).evaluate((el) => {
        // The tokens as the browser resolves them, through the same property.
        const resolve = (prop: "color" | "borderColor", token: string) => {
          const probe = document.createElement("div")
          probe.style[prop] = `var(${token})`
          document.body.append(probe)
          const v = getComputedStyle(probe)[prop]
          probe.remove()
          return v
        }
        const style = (key: string) =>
          getComputedStyle(el.querySelector(`[data-manifest=${key}]`)!)
        return {
          summary: [
            style("summary").color,
            resolve("color", "--muted-foreground"),
          ],
          badgeText: [style("license").color, resolve("color", "--foreground")],
          badgeBorder: [
            style("license").borderColor,
            resolve("borderColor", "--border"),
          ],
        }
      })
      await close(c)
      return got
    }
    const light = await colours("light")
    const dark = await colours("dark")
    expect([
      light.summary[0] === light.summary[1],
      light.badgeText[0] === light.badgeText[1],
      light.badgeBorder[0] === light.badgeBorder[1],
      dark.summary[0] === dark.summary[1],
      dark.badgeText[0] === dark.badgeText[1],
      dark.badgeBorder[0] === dark.badgeBorder[1],
      light.badgeText[0] !== dark.badgeText[0],
    ]).toEqual([true, true, true, true, true, true, true])
  })
})

// flyingrobots/school#277: the sidebar marks an untrusted course (`trusted: false` from
// GET /api/courses) with a neutral Safe mode badge, the registry's outline Badge, and names it in
// the link's accessible name. Oracle: the issue's 2b and 2d.
describe("markup in a course's declaration", () => {
  test("an untrusted course's markup-like summary and author show as literal text and run nothing", async () => {
    const p = await open("/courses/markup")
    await lessons(p).first().waitFor()
    const text = async (key: string) =>
      (await main(p).locator(`[data-manifest=${key}]`).textContent())?.trim()
    expect([await text("summary"), await text("author")]).toEqual([
      markup.summary,
      `By ${markup.author}`,
    ])
    expect(await main(p).locator("img, b").count()).toBe(0)
    expect(await p.locator("img[src=x]").count()).toBe(0)
    // Give a would-be broken image time to fail and fire its handler.
    await p.waitForTimeout(500)
    expect(
      await p.evaluate(() => (window as { __fired?: string }).__fired)
    ).toBe(undefined)
    await close(p.context())
  })
})

describe("the sidebar's safe-mode badge", () => {
  const sidebar = (p: Page) => p.locator("[data-sidebar=sidebar]")
  const badge = (p: Page, course: string) =>
    sidebar(p).locator(`[data-course=${course}] [data-slot=badge]`)

  test("an untrusted course is marked Safe mode in the sidebar, as the course list reports it", async () => {
    const listed: { name: string; trusted: boolean }[] = await (
      await fetch(`${school.url}/api/courses`)
    ).json()
    expect(listed.find((c) => c.name === "guest")?.trusted).toBe(false)
    const p = await open("/courses/aion")
    await badge(p, "guest").waitFor()
    expect([
      (await badge(p, "guest").textContent())?.trim(),
      await badge(p, "guest").getAttribute("data-variant"),
      await sidebar(p)
        .getByRole("link", { name: "guest, shown in safe mode" })
        .getAttribute("href"),
    ]).toEqual(["Safe mode", "outline", "/courses/guest"])
    await close(p.context())
  })

  test("a trusted course has no badge", async () => {
    const p = await open("/courses/aion")
    await badge(p, "guest").waitFor()
    expect(
      await sidebar(p)
        .locator("[data-course] [data-slot=badge]")
        .evaluateAll((els) =>
          els.map((e) =>
            e.closest("[data-course]")!.getAttribute("data-course")
          )
        )
    ).toEqual(["guest", "markup"])
    await close(p.context())
  })

  test("the badge takes the theme's colours, in light and in dark", async () => {
    const colours = async (colorScheme: "light" | "dark") => {
      const c = await browser.newContext({ colorScheme })
      await c.route(/\/api\//, async (route) => {
        const u = new URL(route.request().url())
        await route.fulfill({
          response: await route.fetch({
            url: school.url + u.pathname + u.search,
          }),
        })
      })
      const p = await open("/courses/aion", c)
      await badge(p, "guest").waitFor()
      const got = await badge(p, "guest").evaluate((el) => {
        const resolve = (prop: "color" | "borderColor", token: string) => {
          const probe = document.createElement("div")
          probe.style[prop] = `var(${token})`
          document.body.append(probe)
          const v = getComputedStyle(probe)[prop]
          probe.remove()
          return v
        }
        const have = getComputedStyle(el)
        return {
          text: [have.color, resolve("color", "--foreground")],
          border: [have.borderColor, resolve("borderColor", "--border")],
        }
      })
      await close(c)
      return got
    }
    const light = await colours("light")
    const dark = await colours("dark")
    expect([
      light.text[0] === light.text[1],
      light.border[0] === light.border[1],
      dark.text[0] === dark.text[1],
      dark.border[0] === dark.border[1],
      light.text[0] !== dark.text[0],
    ]).toEqual([true, true, true, true, true])
  })
})

// RFC 5 Table 5.1 step 5 (flyingrobots/school#221): each lesson's card says, in words, how its
// quizzes are holding, with the registry's Badge in the theme's colours. Oracle: the "hold" record
// above, worked from RFC 5 §4.1 and Table 4.5, and the words of RFC 5 Table 4.7, which the home
// timeline's lanes use too (flyingrobots/school#222).
describe("how each lesson is holding", () => {
  const card = (p: Page, id: string) => main(p).locator(`[data-lesson=${id}]`)
  const holding = (p: Page, id: string) =>
    card(p, id).locator("[data-holding] [data-slot=badge]")

  test.each(["light", "dark"] as const)(
    "a lesson with a quiz in each state says how each is holding, in Badges in the theme's colours (%s)",
    async (colorScheme) => {
      const p = await open(
        "/courses/hold",
        await context(undefined, colorScheme)
      )
      await holding(p, "each").first().waitFor()
      expect(await holding(p, "each").allTextContents()).toEqual([
        "1 of 4 quizzes holding",
        "1 still settling",
        "1 ready for another look",
        "1 not started yet",
      ])
      const got = await holding(p, "each")
        .first()
        .evaluate((el) => {
          // The tokens as the browser resolves them, through the same property.
          const probe = document.createElement("div")
          probe.style.backgroundColor = "var(--secondary)"
          probe.style.color = "var(--secondary-foreground)"
          document.body.append(probe)
          const want = getComputedStyle(probe)
          const have = getComputedStyle(el)
          const out = {
            background: have.backgroundColor === want.backgroundColor,
            text: have.color === want.color,
            dark: document.documentElement.classList.contains("dark"),
          }
          probe.remove()
          return out
        })
      expect(got).toEqual({
        background: true,
        text: true,
        dark: colorScheme === "dark",
      })
      await close(p.context())
    }
  )

  // RFC 5 §4.5: the rollup's mean strength is never for display. Every number a card shows is a
  // count of quizzes; none is a percentage, a fraction or a strength.
  test("no card shows a percentage, a fraction or a strength", async () => {
    const p = await open("/courses/hold")
    await holding(p, "each").first().waitFor()
    const text = (await main(p).textContent()) ?? ""
    expect(text).toContain("ready for another look")
    expect(text).not.toMatch(/%|\d\.\d|\d+\s*\/\s*\d+|\bscore|\bstrength/i)
    await close(p.context())
  })

  test("a lesson none of whose quizzes is answered says it is not started yet", async () => {
    const p = await open("/courses/hold")
    await holding(p, "fresh").first().waitFor()
    expect(await holding(p, "fresh").allTextContents()).toEqual([
      "Not started yet",
    ])
    await close(p.context())
  })

  test("a lesson with no quizzes says nothing about holding", async () => {
    const p = await open("/courses/hold")
    await holding(p, "each").first().waitFor()
    expect([
      (await card(p, "none").textContent())?.includes("No quizzes"),
      await card(p, "none").locator("[data-holding]").count(),
    ]).toEqual([true, 0])
    await close(p.context())
  })

  // The app opens the answer outbox's IndexedDB database on every page (web/src/lib/outbox.ts,
  // flyingrobots/school#28), so the database may exist; what counts is that nothing is in it.
  test("nothing is written to browser storage", async () => {
    const p = await open("/courses/hold")
    await holding(p, "each").first().waitFor()
    expect(
      await p.evaluate(async () => {
        const kept: Record<string, number> = {}
        for (const { name } of await indexedDB.databases()) {
          const db = await new Promise<IDBDatabase>((ok, no) => {
            const r = indexedDB.open(name!)
            r.onsuccess = () => ok(r.result)
            r.onerror = () => no(r.error)
          })
          for (const store of Array.from(db.objectStoreNames))
            kept[`${name}/${store}`] = await new Promise<number>((ok, no) => {
              const r = db.transaction(store).objectStore(store).count()
              r.onsuccess = () => ok(r.result)
              r.onerror = () => no(r.error)
            })
          db.close()
        }
        return {
          local: localStorage.length,
          session: sessionStorage.length,
          indexedDB: Object.values(kept).reduce((n, k) => n + k, 0),
        }
      })
    ).toEqual({ local: 0, session: 0, indexedDB: 0 })
    await close(p.context())
  })
})
