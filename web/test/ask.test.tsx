// Asking about a passage on the lesson page (flyingrobots/school#228, RFC 6 §5.6), the parts that
// need no browser: the NDJSON reader for POST /api/ask's answer, the outbox's `drained`, which holds
// a question back until every exposure and submission before it has reached School (RFC 6 §5.1),
// the panel's words against School's voice, and an answer's raw HTML rendered as text.
// Oracles: the architecture reference's Table 4 (one JSON object per line, each an `AskLine`); RFC 6
// §5.1's ordering rule; docs/topics/voice/README.md's test (no "wrong", "fail", "mistake",
// "incorrect", "forgot" or "attempt"); flyingrobots/school#37 (model text is never markup).
import { afterAll, afterEach, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

// happy-dom stands in for the browser for this file only, then gives the globals back.
GlobalRegistrator.register()
afterAll(() => GlobalRegistrator.unregister())
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const React = await import("react")
const { act } = React
const { createRoot } = await import("react-dom/client")
const { readLines, AskUnreadable } = await import("@/lib/ask-api")
const { createOutbox, memoryStore } = await import("@/lib/outbox")
const { ASK_WORDS, AskAnswerText } = await import("@/components/ask")
const { CORPUS } = await import("./xss-corpus")

/** A body that arrives in exactly these chunks of bytes, as a network may split it. */
const bytesBody = (chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) c.enqueue(chunk)
      c.close()
    },
  })

const collect = async (chunks: string[]) => {
  const out: unknown[] = []
  const enc = new TextEncoder()
  for await (const line of readLines(
    bytesBody(chunks.map((s) => enc.encode(s)))
  ))
    out.push(line)
  return out
}

test("the reader yields each line of the answer, whole, however the chunks split it", async () => {
  // Split inside a line, inside a multi-byte character (é is two bytes in UTF-8), and between lines.
  const text =
    '{"type":"stored","conversationId":"c","questionId":"q"}\n' +
    '{"type":"delta","text":"The tilt, café "}\n' +
    '{"type":"delta","text":"sets it."}\n' +
    '{"type":"sources","sources":[{"sourceId":"s","title":"T","quote":"tilt"}]}\n' +
    '{"type":"done","agent":"fake"}\n'
  const bytes = new TextEncoder().encode(text)
  const cut =
    new TextEncoder().encode(text.slice(0, text.indexOf("é"))).length + 1 // inside é
  const out: unknown[] = []
  for await (const line of readLines(
    bytesBody([bytes.slice(0, 20), bytes.slice(20, cut), bytes.slice(cut)])
  ))
    out.push(line)
  expect(out).toEqual([
    { type: "stored", conversationId: "c", questionId: "q" },
    { type: "delta", text: "The tilt, café " },
    { type: "delta", text: "sets it." },
    {
      type: "sources",
      sources: [{ sourceId: "s", title: "T", quote: "tilt" }],
    },
    { type: "done", agent: "fake" },
  ])
})

test("the reader reads a last line with no newline after it", async () => {
  expect(await collect(['{"type":"failed","error":"gone"}'])).toEqual([
    { type: "failed", error: "gone" },
  ])
})

test("the reader refuses a line that is not one of the answer's lines", async () => {
  // Oracle: Table 4 lists five line types; anything else is a reply the page cannot trust.
  const reading = collect(['{"type":"delta","text":"ok"}\n', '{"type":"x"}\n'])
  await expect(reading).rejects.toBeInstanceOf(AskUnreadable)
})

test("drained is false while an item waits for School, and true once School has it", async () => {
  // Oracle: RFC 6 §5.1: a question goes only when nothing made before it is still waiting.
  let reachable = false
  const outbox = createOutbox({
    store: Promise.resolve(memoryStore()),
    send: async () =>
      reachable
        ? { status: "delivered", value: null }
        : { status: "unreachable", error: "offline" },
    backoff: { first: 60_000, max: 60_000 }, // no timer fires during the test
  })
  outbox.record({
    exposureId: "e1",
    encounterId: "enc",
    blockId: "closest",
    kind: "feedback",
  })
  expect(await outbox.drained()).toBe(false)
  reachable = true
  expect(await outbox.drained()).toBe(true)
})

test("drained is true for an outbox with nothing in it", async () => {
  const outbox = createOutbox({
    store: Promise.resolve(memoryStore()),
    send: async () => ({ status: "unreachable", error: "offline" }),
    backoff: { first: 60_000, max: 60_000 },
  })
  expect(await outbox.drained()).toBe(true)
})

test("every string the panel shows passes the voice test", () => {
  const words = Object.values(ASK_WORDS)
  expect(words.length).toBeGreaterThan(5) // zero witnesses would pass anything
  expect(
    words.filter((w) => /wrong|fail|mistake|incorrect|forgot|attempt/i.test(w))
  ).toEqual([])
})

// ---- An answer's raw HTML is inert -------------------------------------------------------------------

let fired = 0
;(globalThis as { pwn?: () => void }).pwn = () => {
  fired++
}

let unmount: (() => void) | undefined
afterEach(() => {
  act(() => unmount?.())
  unmount = undefined
  document.body.innerHTML = ""
})

async function render(node: React.ReactNode): Promise<HTMLElement> {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => root.render(node))
  unmount = () => root.unmount()
  return host
}

/** Every element of `el` that markup in the answer could only have come from. */
const MARKUP =
  "script, img, svg, iframe, object, embed, base, meta, link, style, video, form, button, input, details, math, template, noscript, body"

test.each(CORPUS.map((p) => [p]))(
  "an answer holding %s renders it as text",
  async (payload) => {
    fired = 0
    const host = await render(
      <AskAnswerText text={`Here it is: ${payload}`} streaming={false} />
    )
    await act(async () => new Promise((r) => setTimeout(r, 0)))
    const onHandlers = [...host.querySelectorAll("*")].flatMap((e) =>
      [...e.attributes].filter((a) => a.name.toLowerCase().startsWith("on"))
    )
    const jsLinks = [...host.querySelectorAll("a")].filter((a) =>
      /script:/i.test(a.getAttribute("href") ?? "")
    )
    expect({
      elements: [...host.querySelectorAll(MARKUP)].map((e) => e.localName),
      handlers: onHandlers.length,
      jsLinks: jsLinks.length,
      fired,
    }).toEqual({ elements: [], handlers: 0, jsLinks: 0, fired: 0 })
  }
)

test("an answer's markup is shown as the words it is, and its Markdown still renders", async () => {
  // The positive control: an answer that dropped the markup, or all formatting, would pass the
  // cases above.
  const host = await render(
    <AskAnswerText
      text={"The **tilt** does it.\n\n<script>pwn()</script>"}
      streaming={false}
    />
  )
  expect({
    bold: host.querySelector("[data-streamdown=strong]")?.textContent,
    shown: host.textContent?.includes("<script>pwn()</script>"),
  }).toEqual({ bold: "tilt", shown: true })
})
