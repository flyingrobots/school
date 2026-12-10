// Asking about a passage (RFC 6 §5.3, flyingrobots/school#227, #228), as the lesson page uses it:
// POST /api/ask, whose answer streams as NDJSON, and GET .../conversations, the lesson's
// conversations as the record holds them (docs/topics/architecture/README.md, "Asking about a
// passage"). Every line and reply is parsed with Zod before the page reads it. Nothing here keeps
// a conversation anywhere but in the page's memory: the record is the conversation.
import { z } from "zod"

/** The most characters a passage may hold (server/core/model.ts, PASSAGE_MAX). */
export const PASSAGE_MAX = 2000
/** The most characters a question may hold (server/core/model.ts, QUESTION_MAX). */
export const QUESTION_MAX = 4000

/** A source an answer quoted, checked by School, with the title School gave it. */
export type AskSource = { sourceId: string; title: string; quote: string }

/** One line of POST /api/ask's answer (server/ask.ts, AskLine; the architecture reference's Table 4). */
export const AskLine = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stored"),
    conversationId: z.string(),
    questionId: z.string(),
  }),
  z.object({ type: z.literal("delta"), text: z.string().min(1) }),
  z.object({
    type: z.literal("sources"),
    sources: z.array(
      z.object({ sourceId: z.string(), title: z.string(), quote: z.string() })
    ),
  }),
  z.object({ type: z.literal("done"), agent: z.string().nullable() }),
  z.object({ type: z.literal("failed"), error: z.string().min(1) }),
])
export type AskLine = z.infer<typeof AskLine>

/** A line of the answer that is not one of Table 4's: the rest of the reply cannot be trusted. */
export class AskUnreadable extends Error {}

/** School answered before the stream began, refusing the question: `error` is School's, in words. */
export class AskRefused extends Error {
  readonly status: number
  constructor(status: number, error: string) {
    super(error)
    this.status = status
  }
}

/** School could not be reached, so nothing was asked. */
export class AskUnreachable extends Error {}

/** Each line of an NDJSON body, parsed, as it arrives. A last line needs no newline after it. */
export async function* readLines(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<AskLine> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let held = ""
  const parse = (raw: string): AskLine => {
    let v: unknown
    try {
      v = JSON.parse(raw)
    } catch {
      throw new AskUnreadable("School sent a line the page could not read.")
    }
    const line = AskLine.safeParse(v)
    if (!line.success)
      throw new AskUnreadable("School sent a line the page could not read.")
    return line.data
  }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      held += decoder.decode(value, { stream: true })
      let at = held.indexOf("\n")
      while (at !== -1) {
        const raw = held.slice(0, at)
        held = held.slice(at + 1)
        if (raw.trim() !== "") yield parse(raw)
        at = held.indexOf("\n")
      }
    }
    held += decoder.decode()
    if (held.trim() !== "") yield parse(held)
  } finally {
    reader.releaseLock()
  }
}

/** A question to ask: the first of a conversation names its passage and the block where it begins. */
export type AskBody = {
  course: string
  lesson: string
  conversationId: string
  questionId: string
  encounterId: string
  blockId: string | null
  passage: string | null
  text: string
}

/**
 * Asks one question. Resolves with the answer's lines once School has begun to answer; rejects with
 * AskRefused when School refused it before answering, or AskUnreachable when School could not be
 * reached.
 */
export async function askQuestion(
  body: AskBody,
  signal?: AbortSignal
): Promise<AsyncGenerator<AskLine>> {
  let res: Response
  try {
    res = await fetch("/api/ask", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/x-ndjson",
      },
      body: JSON.stringify(body),
      signal,
    })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new AskUnreachable("School could not be reached.")
  }
  if (res.status !== 200 || res.body === null) {
    const said = z
      .object({ error: z.string() })
      .safeParse(await res.json().catch(() => null))
    throw new AskRefused(
      res.status,
      said.success ? said.data.error : `School answered ${res.status}.`
    )
  }
  return readLines(res.body)
}

const ReplySource = z.object({
  sourceId: z.string(),
  quote: z.string(),
  checked: z.boolean(),
})
const Reply = z.object({
  status: z.enum(["succeeded", "failed"]),
  error: z.string().nullable(),
  text: z.string(),
  sources: z.array(ReplySource),
  agent: z.string().nullable(),
})
const Turn = z.object({
  questionId: z.string(),
  encounterId: z.string(),
  text: z.string().nullable(),
  reply: Reply.nullable(),
})
/** A conversation as the record holds it; only the fields the page shows. */
export const Conversation = z.object({
  kind: z.enum(["ask", "explain"]),
  conversationId: z.string(),
  blockId: z.string(),
  passage: z.string().nullable(),
  questions: z.array(Turn),
})
export type Conversation = z.infer<typeof Conversation>

/** The lesson's conversations, in the record's order. Rejects when School cannot give them. */
export async function lessonConversations(
  course: string,
  lesson: string,
  signal?: AbortSignal
): Promise<Conversation[]> {
  const res = await fetch(
    `/api/courses/${encodeURIComponent(course)}/lessons/${encodeURIComponent(lesson)}/conversations`,
    { headers: { accept: "application/json" }, signal }
  )
  if (!res.ok) throw new Error(`School answered ${res.status}.`)
  return z.array(Conversation).parse(await res.json())
}
