// Asking about a passage on the lesson page (flyingrobots/school#228, RFC 6 §5.6), driven in a real
// browser: Chrome through playwright-core, against the Vite dev server, whose proxy passes the
// page's /api requests to a real School process on the development course in test/fixtures/course.
// The proxy, not a route handler that fetches and fulfils, so the answer reaches the page as School
// streams it. School asks a fake bridge, which streams a scripted answer and can hold it after its
// first piece until the test lets it go.
// Oracles: the issue's acceptance criteria (selecting text and pressing `A` or the button opens the
// panel with the passage; the answer streams in, labelled, with its sources; a reload shows the
// conversation; at 390 px wide the drawer and the bottom bar are used; light and dark render; raw
// HTML in an answer is inert; every string passes the voice test) and its test plan (an empty
// selection, a selection across blocks, offline, state in localStorage). What School stored is read
// back from School's own GET .../conversations, as the architecture reference describes it.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright-core"
import { createServer, type ViteDevServer } from "vite"

import {
  startSchool,
  timeout,
  type Started,
} from "../../server/testing/processes.ts"
import { close } from "./routes.ts"
import { warm } from "./vite.ts"

setDefaultTimeout(30_000)

const web = join(import.meta.dir, "..")
const COURSE = join(import.meta.dir, "fixtures", "course")
const TOKEN = "ask-panel-test-token"

// Each test asks in a course of its own, all served from the one fixture, so no test sees another's
// conversations or resumes another's encounter.
const NAMES = [
  "ask-key",
  "ask-button",
  "ask-reload",
  "ask-phone",
  "ask-light",
  "ask-dark",
  "ask-html",
  "ask-empty",
  "ask-across",
  "ask-offline",
  "ask-held",
  "ask-storage",
] as const
type Name = (typeof NAMES)[number]

/** What the fake bridge answers: its pieces, held after the first until `hold` settles. */
type Script = {
  deltas: string[]
  hold: Promise<void>
  end: "succeeded" | "failed"
}
const SOURCES =
  '\n<sources>[{"source_id":"orbits-seasons","quote":"tilted by about 23.4 degrees"}]</sources>'
const ANSWER = [
  "The Earth's axis is tilted, ",
  "so each hemisphere leans towards the Sun for half the year.",
  SOURCES,
]
let script: Script
let asks = 0
// Each test owns the fake bridge's state, whatever order the tests run in.
beforeEach(() => {
  asks = 0
  script = { deltas: ANSWER, hold: Promise.resolve(), end: "succeeded" }
})

let bridge: ReturnType<typeof Bun.serve>
let school: Started
let browser: Browser
let vite: ViteDevServer
let base = ""
let root: string

beforeAll(
  async () => {
    bridge = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        if (new URL(req.url).pathname !== "/ask")
          return new Response("not found", { status: 404 })
        asks += 1
        const s = script
        const enc = new TextEncoder()
        return new Response(
          new ReadableStream<Uint8Array>({
            async start(c) {
              const line = (v: unknown) =>
                c.enqueue(enc.encode(JSON.stringify(v) + "\n"))
              const [first, ...rest] = s.deltas
              if (first !== undefined) line({ type: "delta", text: first })
              await s.hold
              for (const d of rest) line({ type: "delta", text: d })
              line({
                type: "end",
                status: s.end,
                agent: "fake-asker",
                usage: null,
                error: s.end === "failed" ? "the fake agent stopped" : null,
              })
              c.close()
            },
          }),
          { headers: { "content-type": "application/x-ndjson" } }
        )
      },
    })
    root = mkdtempSync(join(tmpdir(), "school-ask-panel-"))
    const state = join(root, "state")
    school = await startSchool({
      ...process.env,
      SCHOOL_COURSE: undefined,
      SCHOOL_COURSES: NAMES.map((n) => `${n}=${COURSE}`).join(","),
      SCHOOL_STATE: state,
      SCHOOL_DATABASE_URL: `pglite:${join(state, "record")}`,
      SCHOOL_BRIDGE_URL: bridge.url.href.replace(/\/$/, ""),
      SCHOOL_BRIDGE_TOKEN: TOKEN,
      HOST: "127.0.0.1",
    })
    vite = await createServer({
      root: web,
      configFile: join(web, "vite.config.ts"),
      logLevel: "silent",
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: { "/api": { target: school.url, changeOrigin: true } },
      },
    })
    await vite.listen()
    base = vite.resolvedUrls!.local[0]!.replace(/\/$/, "")
    // A missing Chrome fails here, loudly; it is never a skip.
    browser = await chromium.launch({ channel: "chrome" })
    await warm(browser, base)
  },
  timeout(1) + 40_000
)

afterAll(async () => {
  await browser?.close()
  await vite?.close()
  school?.proc.kill("SIGKILL")
  await school?.proc.exited
  bridge?.stop(true)
  if (root) rmSync(root, { recursive: true, force: true })
})

/** Requests each context fails as if it had no network, by path. */
const unreachable = new Map<BrowserContext, RegExp>()

async function newPage(
  options: {
    viewport?: { width: number; height: number }
    colorScheme?: "light" | "dark"
  } = {}
): Promise<Page> {
  const c = await browser.newContext({
    viewport: options.viewport ?? { width: 1280, height: 800 },
    colorScheme: options.colorScheme ?? "light",
  })
  // `continue`, never fetch and fulfil: the page must see the answer as it streams.
  await c.route(/\/api\//, async (route) => {
    const off = unreachable.get(c)
    if (off?.test(new URL(route.request().url()).pathname))
      return route.abort("internetdisconnected")
    await route.continue().catch(() => {})
  })
  const p = await c.newPage()
  p.setDefaultTimeout(5_000)
  return p
}

async function open(course: Name, options?: Parameters<typeof newPage>[0]) {
  const p = await newPage(options)
  await p.goto(`${base}/courses/${course}/lessons/orbits`)
  await p
    .getByRole("heading", { level: 1, name: "Orbits", exact: true })
    .waitFor()
  return p
}

/**
 * Selects text in the lesson as a learner would with a mouse: from `from` in block `fromBlock` to
 * the end of `to` in block `toBlock` (by default the end of `from`).
 */
async function select(
  p: Page,
  fromBlock: string,
  from: string,
  toBlock = fromBlock,
  to = from
) {
  await p.evaluate(
    ([fb, f, tb, t]) => {
      const find = (block: string, text: string): [Text, number] => {
        const el = document.querySelector(`[data-block-id="${block}"]`)
        if (el === null) throw new Error(`no block ${block}`)
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
          const at = (n as Text).data.indexOf(text)
          if (at >= 0) return [n as Text, at]
        }
        throw new Error(`no "${text}" in block ${block}`)
      }
      const [start, s] = find(fb!, f!)
      const [end, e] = find(tb!, t!)
      const r = document.createRange()
      r.setStart(start, s)
      r.setEnd(end, e + t!.length)
      const sel = getSelection()!
      sel.removeAllRanges()
      sel.addRange(r)
    },
    [fromBlock, from, toBlock, to]
  )
}

const PASSAGE = "is tilted by about 23.4 degrees"
const QUESTION = "Why does the tilt matter more than the distance?"

const panel = (p: Page) => p.locator("[data-ask=panel]")
const answer = (p: Page) => p.locator("[data-ask=answer]").last()

/** Types the question in the open panel and sends it with Enter. */
async function ask(p: Page, question = QUESTION) {
  const box = panel(p).getByRole("textbox")
  await box.fill(question)
  await box.press("Enter")
}

/** The lesson's conversations, from School itself, as the record holds them. */
async function conversations(course: Name) {
  const res = await fetch(
    `${school.url}/api/courses/${course}/lessons/orbits/conversations`
  )
  return (await res.json()) as {
    kind: string
    blockId: string
    passage: string
    questions: {
      text: string
      reply: { status: string; text: string } | null
    }[]
  }[]
}

const VOICE = /wrong|fail|mistake|incorrect|forgot|attempt/i

describe("asking about a passage (flyingrobots/school#228)", () => {
  test("selecting text and pressing A opens the panel with the passage, and the answer streams in, labelled, with its sources", async () => {
    let release = () => {}
    script = {
      ...script,
      hold: new Promise<void>((r) => {
        release = r
      }),
    }
    const p = await open("ask-key")
    await select(p, "orbits-tilt", PASSAGE)
    await p.keyboard.press("a")
    await panel(p).waitFor()
    expect(
      await panel(p).locator("[data-ask=passage]").textContent()
    ).toContain(PASSAGE)

    await ask(p)
    // The first piece is on the page while the bridge still holds the rest: it streamed.
    await answer(p).getByText("The Earth's axis is tilted,").waitFor()
    expect(await answer(p).getAttribute("data-state")).toBe("streaming")
    expect(await panel(p).locator("[data-ask=sources]").count()).toBe(0)

    release()
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()
    const shown = await answer(p).textContent()
    expect({
      label: shown?.includes("AI answer"),
      rest: shown?.includes("leans towards the Sun for half the year."),
      block: shown?.includes("<sources>"),
      agent: shown?.includes("fake-asker"),
    }).toEqual({ label: true, rest: true, block: false, agent: true })
    const sources = await answer(p).locator("[data-ask=sources]").textContent()
    expect({
      title: sources?.includes("Why the seasons turn"),
      quote: sources?.includes("tilted by about 23.4 degrees"),
    }).toEqual({ title: true, quote: true })
    // Every string on the panel, the model's answer included, passes the voice test.
    expect(VOICE.exec((await panel(p).textContent()) ?? "")).toBeNull()

    const stored = await conversations("ask-key")
    expect(
      stored.map((c) => ({
        kind: c.kind,
        blockId: c.blockId,
        passage: c.passage,
        questions: c.questions.map((q) => [q.text, q.reply?.status]),
      }))
    ).toEqual([
      {
        kind: "ask",
        blockId: "orbits-tilt",
        passage: PASSAGE,
        questions: [[QUESTION, "succeeded"]],
      },
    ])
    await close(p.context())
  })

  test("the Ask about this button opens the panel too, beside the selection on a wide screen", async () => {
    const p = await open("ask-button")
    await select(p, "orbits-tilt", PASSAGE)
    const offer = p.locator("[data-ask=offer]")
    await offer.waitFor()
    expect({
      kbd: await offer.locator("kbd").textContent(),
      bar: await p.locator("[data-ask=bar]").count(),
    }).toEqual({ kbd: "A", bar: 0 })
    await offer.getByRole("button", { name: /Ask about this/ }).click()
    await panel(p).waitFor()
    expect({
      passage: (
        await panel(p).locator("[data-ask=passage]").textContent()
      )?.includes(PASSAGE),
      sheet: await p
        .locator("[data-slot=sheet-content] [data-ask=panel]")
        .count(),
      drawer: await p.locator("[data-slot=drawer-content]").count(),
    }).toEqual({ passage: true, sheet: 1, drawer: 0 })
    await close(p.context())
  })

  test("a reload shows the conversation, read back from the record", async () => {
    const p = await open("ask-reload")
    await select(p, "orbits-tilt", PASSAGE)
    await p.keyboard.press("a")
    await ask(p)
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()

    await p.reload()
    await p
      .getByRole("heading", { level: 1, name: "Orbits", exact: true })
      .waitFor()
    await p.getByRole("button", { name: /Your questions/ }).click()
    await panel(p).waitFor()
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()
    const shown = await panel(p).textContent()
    expect({
      passage: shown?.includes(PASSAGE),
      question: shown?.includes(QUESTION),
      answer: shown?.includes("leans towards the Sun for half the year."),
      label: shown?.includes("AI answer"),
      source: (
        await answer(p).locator("[data-ask=sources]").textContent()
      )?.includes("Why the seasons turn"),
    }).toEqual({
      passage: true,
      question: true,
      answer: true,
      label: true,
      source: true,
    })
    await close(p.context())
  })

  test("at 390 px wide the ask button is in a bar at the bottom and the panel is a drawer", async () => {
    const p = await open("ask-phone", { viewport: { width: 390, height: 844 } })
    await select(p, "orbits-tilt", PASSAGE)
    const bar = p.locator("[data-ask=bar]")
    await bar.waitFor()
    const placed = await bar.evaluate((el) => ({
      position: getComputedStyle(el).position,
      bottom: Math.round(
        window.innerHeight - el.getBoundingClientRect().bottom
      ),
    }))
    expect({
      position: placed.position,
      nearBottom: placed.bottom >= 0 && placed.bottom <= 32,
      offer: await p.locator("[data-ask=offer]").count(),
    }).toEqual({ position: "fixed", nearBottom: true, offer: 0 })
    await bar.getByRole("button", { name: /Ask about this/ }).click()
    await panel(p).waitFor()
    expect({
      drawer: await p
        .locator("[data-slot=drawer-content] [data-ask=panel]")
        .count(),
      sheet: await p.locator("[data-slot=sheet-content]").count(),
    }).toEqual({ drawer: 1, sheet: 0 })
    await ask(p)
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()
    await close(p.context())
  })

  test.each([["light" as const], ["dark" as const]])(
    "the panel takes the theme's popover colours in %s",
    async (scheme) => {
      const p = await open(scheme === "light" ? "ask-light" : "ask-dark", {
        colorScheme: scheme,
      })
      await select(p, "orbits-tilt", PASSAGE)
      await p.keyboard.press("a")
      await panel(p).waitFor()
      const got = await p
        .locator("[data-slot=sheet-content]")
        .evaluate((el) => {
          // The tokens as the browser resolves them, through the same property.
          const probe = document.createElement("div")
          probe.style.backgroundColor = "var(--popover)"
          probe.style.color = "var(--popover-foreground)"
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
        dark: scheme === "dark",
      })
      await close(p.context())
    }
  )

  test("raw HTML in an answer is shown as text and never runs", async () => {
    script = {
      ...script,
      deltas: [
        "Here is markup: ",
        '<img src=x onerror="window.pwned=1"> and <script>window.pwned=1</script>',
        SOURCES,
      ],
    }
    const p = await open("ask-html")
    await select(p, "orbits-tilt", PASSAGE)
    await p.keyboard.press("a")
    await ask(p)
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()
    expect({
      pwned: await p.evaluate(
        () => (window as { pwned?: number }).pwned ?? null
      ),
      elements: await answer(p).locator("img, script").count(),
      text: (await answer(p).textContent())?.includes(
        '<img src=x onerror="window.pwned=1">'
      ),
    }).toEqual({ pwned: null, elements: 0, text: true })
    await close(p.context())
  })

  test("with nothing selected, A does nothing and nothing offers to ask", async () => {
    const p = await open("ask-empty")
    await p.keyboard.press("a")
    // A collapsed selection, as a click leaves, is no passage either.
    await p.evaluate(() => {
      const t = document.querySelector('[data-block-id="orbits-tilt"] p')!
      getSelection()!.collapse(t.firstChild!, 3)
    })
    await p.keyboard.press("a")
    await p.waitForTimeout(300) // the panel would open at once; give it the chance
    expect({
      panel: await panel(p).count(),
      offer: await p.locator("[data-ask=offer]").count(),
      bar: await p.locator("[data-ask=bar]").count(),
    }).toEqual({ panel: 0, offer: 0, bar: 0 })
    await close(p.context())
  })

  test("a selection across blocks is asked about from the block where it begins", async () => {
    const p = await open("ask-across")
    await select(
      p,
      "orbits-kepler",
      "with the Sun at one of the two foci",
      "orbits-tilt",
      "barely changes over a year"
    )
    await p.keyboard.press("a")
    await panel(p).waitFor()
    await ask(p)
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()
    const [c] = await conversations("ask-across")
    expect({
      blockId: c?.blockId,
      begins: c?.passage.startsWith("with the Sun at one of the two foci"),
      ends: c?.passage.trimEnd().endsWith("barely changes over a year"),
    }).toEqual({ blockId: "orbits-kepler", begins: true, ends: true })
    await close(p.context())
  })

  test("offline, the question is kept and the panel says School can't be reached", async () => {
    const p = await open("ask-offline")
    unreachable.set(p.context(), /^\/api\/ask$/)
    await select(p, "orbits-tilt", PASSAGE)
    await p.keyboard.press("a")
    await ask(p)
    const note = panel(p).locator("[data-ask=notice]")
    await note.waitFor()
    expect({
      note: await note.textContent(),
      kept: await panel(p).getByRole("textbox").inputValue(),
      asks,
      stored: (await conversations("ask-offline")).length,
    }).toEqual({
      note: "School can't be reached right now. Would you like to ask once it's back?",
      kept: QUESTION,
      asks: 0,
      stored: 0,
    })

    unreachable.delete(p.context())
    await panel(p).getByRole("button", { name: /^Ask/ }).click()
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()
    expect((await conversations("ask-offline")).length).toBe(1)
    await close(p.context())
  })

  test("a question waits until an answer made offline before it has reached School", async () => {
    const p = await open("ask-held")
    unreachable.set(p.context(), /^\/api\/(answer|exposure)$/)
    const quiz = p.locator('[data-quiz=root][data-quiz-id="closest"]')
    await quiz.locator("[data-choice=venus]").click()
    await p
      .locator('[data-quiz=root][data-quiz-id="closest"][data-state=queued]')
      .waitFor()

    await select(p, "orbits-tilt", PASSAGE)
    await p.keyboard.press("a")
    await ask(p)
    await panel(p).locator("[data-ask=notice]").waitFor()
    // The question was not sent: School's record holds no conversation and the bridge was never asked.
    expect({
      asks,
      stored: (await conversations("ask-held")).length,
    }).toEqual({ asks: 0, stored: 0 })

    unreachable.delete(p.context())
    await p.evaluate(() => window.dispatchEvent(new Event("online")))
    await p
      .locator('[data-quiz=root][data-quiz-id="closest"][data-state=wrong]')
      .waitFor()
    await panel(p).getByRole("button", { name: /^Ask/ }).click()
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()
    expect(asks).toBe(1)
    await close(p.context())
  })

  test("nothing about a conversation is kept in browser storage", async () => {
    const p = await open("ask-storage")
    await select(p, "orbits-tilt", PASSAGE)
    await p.keyboard.press("a")
    await ask(p)
    await p.locator("[data-ask=answer][data-state=succeeded]").waitFor()
    const kept = await p.evaluate(async () => ({
      local: Object.keys(localStorage),
      session: Object.keys(sessionStorage),
      // The outbox's own database is the only one, and it holds exposures and submissions.
      databases: (await indexedDB.databases()).map((d) => d.name).sort(),
    }))
    expect(kept.local).toEqual([])
    expect(kept.session).toEqual([])
    expect(kept.databases.filter((d) => d !== "school-outbox")).toEqual([])
    await close(p.context())
  })
})
