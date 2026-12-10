// Asking about a passage on the lesson page (flyingrobots/school#228, RFC 6 §5.6). Selecting text in
// the lesson offers Ask about this (`A`): in a Popover beside the selection on a wide screen, and in
// a bar fixed to the bottom of the screen on a phone, clear of the phone's own selection menu. The
// panel is a non-modal Sheet on the right on a wide screen, so the lesson stays readable beside it,
// and a Drawer from the bottom on a phone. It quotes the passage, takes the question, and shows the
// answer as School streams it, labelled as AI, with the parts of the course it quoted.
// The record is the conversation (RFC 6 §5.2): the page keeps a question only in its memory until
// School has it, and on load reads this encounter's conversations back from School. Nothing goes
// in browser storage. A question is sent only once the outbox is empty, so its `ai-help` exposure
// never comes before an answer or exposure the learner made first (RFC 6 §5.1).
// Built only from the registry's components; the answer's text goes through the markdown item with
// any raw HTML in it turned into text, so markup a model writes is shown, never run
// (flyingrobots/school#37).
import * as React from "react"
import { cn } from "cn"
import { useShortcut } from "@ui-sdk/react/shortcuts"
import {
  BookOpenIcon,
  BotIcon,
  MessageCircleQuestionIcon,
  QuoteIcon,
  SendIcon,
} from "lucide-react"
import { defaultRemarkPlugins } from "streamdown"

import { Markdown } from "@/components/markdown"
import { Badge } from "@/components/ui/badge"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
} from "@/components/ui/item"
import { Kbd } from "@/components/ui/kbd"
import {
  Message,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from "@/components/ui/message"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import {
  Trace,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace"
import { useIsMobile } from "@/hooks/use-mobile"
import * as askApi from "@/lib/ask-api"
import { outbox } from "@/lib/outbox"
import * as readAloud from "@/lib/read-aloud"
import * as api from "@/lib/school-api"

/** Every string the panel shows of its own, in School's voice (docs/topics/voice/README.md). */
export const ASK_WORDS = {
  offer: "Ask about this",
  title: "Ask about this passage",
  description: "The passage you selected, and what you'd like to know.",
  yours: "Your questions",
  placeholder: "What would you like to know about this passage?",
  send: "Ask",
  again: "Ask again",
  reading: "Reading the passage…",
  label: "AI answer",
  answeredBy: "Answered by",
  sources: "From this course",
  noSource:
    "This answer doesn't point to a part of this course. Would the course's own sources help here?",
  disclaimer:
    "Answers come from an AI and may not be right; each one shows the parts of this course it used.",
  noAnswer: "No answer came back this time. Would you like to ask again?",
  unanswered:
    "This question has no saved answer. Would you like to ask it again?",
  offline:
    "School can't be reached right now. Would you like to ask once it's back?",
  tooLong:
    "That's more than School can ask about at once. Would you like to select a shorter passage?",
} as const

// ---- The answer's text ---------------------------------------------------------------------------

type MdNode = { type: string; children?: MdNode[] }

/** A remark plugin: raw HTML in the answer becomes text, so it is shown as written and never parsed. */
function htmlAsText() {
  const walk = (n: MdNode) => {
    if (n.type === "html") n.type = "text"
    n.children?.forEach(walk)
  }
  return walk
}
const REMARK = [...Object.values(defaultRemarkPlugins), htmlAsText]

/** An answer's text as Markdown, with any raw HTML in it shown as text. */
export function AskAnswerText({
  text,
  streaming,
}: {
  text: string
  streaming: boolean
}) {
  return (
    <Markdown
      className="text-base"
      remarkPlugins={REMARK}
      isAnimating={streaming}
    >
      {text}
    </Markdown>
  )
}

// ---- The conversation, as the panel holds it ------------------------------------------------------

type Turn = {
  questionId: string
  text: string
  status: "streaming" | "succeeded" | "failed" | "unanswered"
  answer: string
  sources: askApi.AskSource[]
  agent: string | null
}
type Thread = {
  conversationId: string
  blockId: string
  passage: string
  turns: Turn[]
}
/** A passage selected and not yet asked about: nothing of it is in the record. */
type Draft = { conversationId: string; blockId: string; passage: string }

/** Each source's title, as School titles it: the lesson and its top-level sections by their titles. */
function titlesOf(page: api.Block): Map<string, string> {
  const titles = new Map<string, string>()
  if (page.type !== "page") return titles
  titles.set(page.id, page.title)
  for (const c of page.children)
    if (c.type === "section") titles.set(c.id, c.title)
  return titles
}

/** A conversation as the record holds it, as the panel shows it: only the quotes School checked. */
function threadOf(c: askApi.Conversation, titles: Map<string, string>): Thread {
  return {
    conversationId: c.conversationId,
    blockId: c.blockId,
    passage: c.passage ?? "",
    turns: c.questions.map((q) => ({
      questionId: q.questionId,
      text: q.text ?? "",
      status: q.reply === null ? "unanswered" : q.reply.status,
      answer: q.reply?.text ?? "",
      sources: (q.reply?.sources ?? [])
        .filter((s) => s.checked)
        .map((s) => ({
          sourceId: s.sourceId,
          quote: s.quote,
          title:
            titles.get(s.sourceId) ?? s.sourceId.replace(/^reference\//, ""),
        })),
      agent: q.reply?.agent ?? null,
    })),
  }
}

// ---- The selection ---------------------------------------------------------------------------------

type Selected = {
  blockId: string
  passage: string
  rect: DOMRect
}

/**
 * The passage the learner has selected in the lesson's body, anchored to the block where it begins
 * (RFC 6 §5.6), or null: nothing selected, only whitespace, or a selection outside the lesson or
 * inside a text field.
 */
function selectedPassage(pageId: string): Selected | null {
  const sel = window.getSelection()
  if (sel === null || sel.rangeCount === 0 || sel.isCollapsed) return null
  const passage = sel.toString().trim()
  if (passage === "") return null
  const range = sel.getRangeAt(0)
  const start = range.startContainer
  const el = start instanceof Element ? start : start.parentElement
  if (el === null || el.closest("[data-lesson=body]") === null) return null
  if (el.closest("input, textarea, [contenteditable=true]") !== null)
    return null
  const blockId =
    el.closest("[data-block-id]")?.getAttribute("data-block-id") ??
    el.closest("[data-lesson=section]")?.id ??
    pageId
  return { blockId, passage, rect: range.getBoundingClientRect() }
}

function useSelected(pageId: string): Selected | null {
  const [selected, setSelected] = React.useState<Selected | null>(null)
  React.useEffect(() => {
    const read = () => setSelected(selectedPassage(pageId))
    document.addEventListener("selectionchange", read)
    read()
    return () => document.removeEventListener("selectionchange", read)
  }, [pageId])
  return selected
}

/** Pressing the offer keeps the selection it was shown for, so the offer stays until the click. */
const keepSelection = (e: React.MouseEvent) => e.preventDefault()

/** True while the learner is typing, or focus is in an explain block, whose keys are its own. */
const typing = () =>
  document.activeElement?.closest(
    "input, textarea, [contenteditable=true], [data-explain=root]"
  ) != null

// ---- The parts of the panel ------------------------------------------------------------------------

function Passage({ text }: { text: string }) {
  return (
    <Item variant="muted" className="items-start" data-ask="passage">
      <ItemMedia variant="icon">
        <QuoteIcon />
      </ItemMedia>
      <ItemContent>
        <ItemDescription className="line-clamp-none text-base whitespace-pre-wrap italic">
          {text}
        </ItemDescription>
      </ItemContent>
    </Item>
  )
}

function Sources({
  course,
  sources,
}: {
  course: string
  sources: askApi.AskSource[]
}) {
  const href = (id: string) =>
    id.startsWith("reference/")
      ? api.referenceHref(course, id.slice("reference/".length))
      : `#${id}`
  return (
    <Trace data-ask="sources" aria-label={ASK_WORDS.sources}>
      <span className="text-sm font-medium text-muted-foreground">
        {ASK_WORDS.sources}
      </span>
      {sources.map((s, i) => (
        <span key={`${s.sourceId}-${i}`} className="flex flex-col gap-1">
          <a
            href={href(s.sourceId)}
            {...(s.sourceId.startsWith("reference/")
              ? { target: "_blank", rel: "noreferrer" }
              : {})}
          >
            <TraceLine>
              <TraceIcon>
                <BookOpenIcon />
              </TraceIcon>
              <TraceTitle className="text-base">{s.title}</TraceTitle>
            </TraceLine>
          </a>
          <TraceDescription className="text-base italic">
            “{s.quote}”
          </TraceDescription>
        </span>
      ))}
    </Trace>
  )
}

function Answer({
  course,
  turn,
  onAgain,
  busy,
}: {
  course: string
  turn: Turn
  onAgain: (() => void) | null
  busy: boolean
}) {
  const waiting = turn.status === "streaming" && turn.answer === ""
  return (
    <Message data-ask="answer" data-state={turn.status}>
      <MessageContent>
        <MessageHeader className="gap-2 px-0">
          <Badge variant="outline">
            <BotIcon /> {ASK_WORDS.label}
          </Badge>
        </MessageHeader>
        {waiting && (
          <span
            className="flex items-center gap-2 text-base text-muted-foreground"
            aria-live="polite"
          >
            <Spinner /> {ASK_WORDS.reading}
          </span>
        )}
        {turn.answer !== "" && (
          <AskAnswerText
            text={turn.answer}
            streaming={turn.status === "streaming"}
          />
        )}
        {turn.status === "succeeded" &&
          (turn.sources.length > 0 ? (
            <Sources course={course} sources={turn.sources} />
          ) : (
            <span className="text-base text-muted-foreground">
              {ASK_WORDS.noSource}
            </span>
          ))}
        {(turn.status === "failed" || turn.status === "unanswered") && (
          <span className="flex flex-wrap items-center gap-3 text-base">
            {turn.status === "failed"
              ? ASK_WORDS.noAnswer
              : ASK_WORDS.unanswered}
            {onAgain !== null && (
              <Button
                variant="outline"
                size="lg"
                disabled={busy}
                onClick={onAgain}
              >
                {ASK_WORDS.again}
              </Button>
            )}
          </span>
        )}
        {turn.agent !== null && (
          <MessageFooter className="px-0 text-sm">
            {ASK_WORDS.answeredBy} {turn.agent}
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  )
}

function Question({ text }: { text: string }) {
  return (
    <Message align="end">
      <MessageContent>
        <Bubble variant="secondary" align="end">
          <BubbleContent className="text-base whitespace-pre-wrap">
            {text}
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}

function Composer({
  value,
  onChange,
  onSend,
  busy,
}: {
  value: string
  onChange: (v: string) => void
  onSend: () => void
  busy: boolean
}) {
  const ready = value.trim() !== "" && !busy
  return (
    <InputGroup>
      <InputGroupTextarea
        autoFocus
        aria-label={ASK_WORDS.placeholder}
        placeholder={ASK_WORDS.placeholder}
        className="min-h-20 text-base"
        maxLength={askApi.QUESTION_MAX}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (ready) onSend()
          }
        }}
      />
      <InputGroupAddon align="block-end" className="justify-end">
        <InputGroupButton
          variant="default"
          size="sm"
          aria-keyshortcuts="Enter"
          disabled={!ready}
          onClick={onSend}
        >
          {busy ? <Spinner /> : <SendIcon />}
          {ASK_WORDS.send}
          <Kbd>↵</Kbd>
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  )
}

// ---- The whole -------------------------------------------------------------------------------------

/**
 * Ask about this, for one lesson in one encounter: the offer at the selection, the panel, and,
 * once this encounter holds a conversation, Your questions to open it again.
 */
export function AskAbout({
  course,
  page,
  encounterId,
}: {
  course: string
  page: api.Block
  encounterId: string
}) {
  const mobile = useIsMobile()
  const selected = useSelected(page.id)
  const reading = readAloud.useReadAloud()
  const titles = React.useMemo(() => titlesOf(page), [page])
  const [open, setOpen] = React.useState(false)
  const [threads, setThreads] = React.useState<Thread[]>([])
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [text, setText] = React.useState("")
  const [notice, setNotice] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  // This encounter's conversations, from the record. Earlier encounters' are a later step (RFC 6 step 7).
  React.useEffect(() => {
    const abort = new AbortController()
    askApi.lessonConversations(course, page.id, abort.signal).then(
      (all) => {
        const mine = all
          .filter(
            (c) =>
              c.kind === "ask" && c.questions[0]?.encounterId === encounterId
          )
          .map((c) => threadOf(c, titles))
        setThreads((live) => [
          ...mine.filter(
            (m) => !live.some((l) => l.conversationId === m.conversationId)
          ),
          ...live,
        ])
      },
      () => {} // the page still asks; there is simply nothing earlier to show
    )
    return () => abort.abort()
  }, [course, page.id, encounterId, titles])

  const tooLong =
    selected !== null && selected.passage.length > askApi.PASSAGE_MAX
  const begin = () => {
    // The selection now, or the one the offer was shown for, if a tap cleared it on its way.
    const s = selectedPassage(page.id) ?? selected
    if (s === null || s.passage.length > askApi.PASSAGE_MAX) return
    setDraft({
      conversationId: api.uuid(),
      blockId: s.blockId,
      passage: s.passage,
    })
    setText("")
    setNotice(null)
    setOpen(true)
  }
  useShortcut("a", begin, {
    when: () => !typing() && selectedPassage(page.id) !== null,
    description: "Ask about the selected passage",
  })

  const update = (
    conversationId: string,
    questionId: string,
    f: (t: Turn) => Turn
  ) =>
    setThreads((all) =>
      all.map((th) =>
        th.conversationId !== conversationId
          ? th
          : {
              ...th,
              turns: th.turns.map((t) =>
                t.questionId === questionId ? f(t) : t
              ),
            }
      )
    )

  /** Sends one question: the draft's first, or another in a conversation the record holds. */
  const send = async (
    target: { draft: Draft; text: string } | { thread: Thread; text: string }
  ) => {
    setNotice(null)
    setBusy(true)
    try {
      // RFC 6 §5.1: nothing the learner made before the question may still be waiting.
      if (!(await outbox().drained())) {
        setNotice(ASK_WORDS.offline)
        return
      }
      const questionId = api.uuid()
      const first = "draft" in target
      const where = first ? target.draft : target.thread
      let lines: AsyncGenerator<askApi.AskLine>
      try {
        lines = await askApi.askQuestion({
          course,
          lesson: page.id,
          conversationId: where.conversationId,
          questionId,
          encounterId,
          blockId: first ? target.draft.blockId : null,
          passage: first ? target.draft.passage : null,
          text: target.text.trim(),
        })
      } catch (e) {
        setNotice(
          e instanceof askApi.AskRefused ? e.message : ASK_WORDS.offline
        )
        return
      }
      const turn: Turn = {
        questionId,
        text: target.text.trim(),
        status: "streaming",
        answer: "",
        sources: [],
        agent: null,
      }
      if (first) {
        setThreads((all) => [...all, { ...target.draft, turns: [turn] }])
        setDraft(null)
        setText("")
      } else
        setThreads((all) =>
          all.map((th) =>
            th.conversationId === where.conversationId
              ? { ...th, turns: [...th.turns, turn] }
              : th
          )
        )
      const set = (f: (t: Turn) => Turn) =>
        update(where.conversationId, questionId, f)
      let ended = false
      try {
        for await (const line of lines) {
          switch (line.type) {
            case "stored":
              break
            case "delta":
              set((t) => ({ ...t, answer: t.answer + line.text }))
              break
            case "sources":
              set((t) => ({ ...t, sources: line.sources }))
              break
            case "done":
              ended = true
              set((t) => ({ ...t, status: "succeeded", agent: line.agent }))
              break
            case "failed":
              ended = true
              set((t) => ({ ...t, status: "failed" }))
              break
            default: {
              const never: never = line
              return never
            }
          }
        }
      } catch {
        // Cut off, or a line the page cannot read: the record says what it holds.
      }
      if (!ended) set((t) => ({ ...t, status: "failed" }))
    } finally {
      setBusy(false)
    }
  }

  const body = (
    <div
      data-ask="panel"
      className="flex min-h-0 flex-1 flex-col gap-4 px-4 pb-4"
    >
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-6 pr-3">
          {threads.map((th) => {
            const last = th.turns[th.turns.length - 1]
            const again =
              last !== undefined &&
              (last.status === "failed" || last.status === "unanswered")
                ? () => void send({ thread: th, text: last.text })
                : null
            return (
              <section
                key={th.conversationId}
                data-ask="conversation"
                className="flex flex-col gap-4"
              >
                <Passage text={th.passage} />
                {th.turns.map((t) => (
                  <React.Fragment key={t.questionId}>
                    <Question text={t.text} />
                    <Answer
                      course={course}
                      turn={t}
                      busy={busy}
                      onAgain={t === last ? again : null}
                    />
                  </React.Fragment>
                ))}
              </section>
            )
          })}
          {draft !== null && (
            <section data-ask="draft" className="flex flex-col gap-4">
              <Passage text={draft.passage} />
            </section>
          )}
        </div>
      </ScrollArea>
      {notice !== null && (
        <p data-ask="notice" role="status" className="text-base">
          {notice}
        </p>
      )}
      {draft !== null && (
        <Composer
          value={text}
          onChange={setText}
          busy={busy}
          onSend={() => void send({ draft, text })}
        />
      )}
      <p data-ask="disclaimer" className="text-sm text-muted-foreground">
        {ASK_WORDS.disclaimer}
      </p>
    </div>
  )

  const offering = selected !== null && !open
  return (
    <>
      {threads.length > 0 && (
        <Button variant="outline" size="lg" onClick={() => setOpen(true)}>
          <MessageCircleQuestionIcon data-icon="inline-start" />
          {ASK_WORDS.yours}
          <Badge variant="secondary" data-icon="inline-end">
            {threads.length}
          </Badge>
        </Button>
      )}

      {!mobile && (
        <Popover open={offering}>
          <PopoverAnchor
            virtualRef={{
              current: {
                getBoundingClientRect: () =>
                  selected?.rect ?? new DOMRect(0, 0, 0, 0),
              },
            }}
          />
          <PopoverContent
            data-ask="offer"
            side="top"
            className="w-auto"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            {tooLong ? (
              <p className="max-w-72 text-base">{ASK_WORDS.tooLong}</p>
            ) : (
              <Button
                size="lg"
                aria-keyshortcuts="A"
                onMouseDown={keepSelection}
                onClick={begin}
              >
                <MessageCircleQuestionIcon data-icon="inline-start" />
                {ASK_WORDS.offer}
                <Kbd data-icon="inline-end">A</Kbd>
              </Button>
            )}
          </PopoverContent>
        </Popover>
      )}

      {mobile && offering && (
        <Card
          data-ask="bar"
          role="region"
          aria-label={ASK_WORDS.offer}
          className={cn(
            "fixed inset-x-4 z-40 mx-auto max-w-3xl py-3 shadow-lg",
            // Above the read-aloud bar while it shows.
            reading !== null ? "bottom-24" : "bottom-4"
          )}
        >
          <CardContent className="flex items-center justify-center px-4">
            {tooLong ? (
              <p className="text-base">{ASK_WORDS.tooLong}</p>
            ) : (
              <Button
                size="lg"
                className="w-full"
                aria-keyshortcuts="A"
                onMouseDown={keepSelection}
                onClick={begin}
              >
                <MessageCircleQuestionIcon data-icon="inline-start" />
                {ASK_WORDS.offer}
                <Kbd data-icon="inline-end">A</Kbd>
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {mobile ? (
        <Drawer open={open} onOpenChange={setOpen}>
          <DrawerContent className="h-[80vh]">
            <DrawerHeader>
              <DrawerTitle className="text-lg">{ASK_WORDS.title}</DrawerTitle>
              <DrawerDescription className="text-base">
                {ASK_WORDS.description}
              </DrawerDescription>
            </DrawerHeader>
            {body}
          </DrawerContent>
        </Drawer>
      ) : (
        <Sheet open={open} onOpenChange={setOpen} modal={false}>
          <SheetContent
            side="right"
            className="w-full sm:max-w-xl"
            // The lesson stays usable beside the panel: selecting in it does not close it.
            onInteractOutside={(e) => e.preventDefault()}
          >
            <SheetHeader>
              <SheetTitle className="text-lg">{ASK_WORDS.title}</SheetTitle>
              <SheetDescription className="text-base">
                {ASK_WORDS.description}
              </SheetDescription>
            </SheetHeader>
            {body}
          </SheetContent>
        </Sheet>
      )}
    </>
  )
}
