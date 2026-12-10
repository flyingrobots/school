// Asking about a passage on the lesson page (flyingrobots/school#228, RFC 6 §5.6). Not built yet:
// the names the tests import, with nothing behind them.
import type * as api from "@/lib/school-api"

/** Every string the panel shows of its own, in School's voice (docs/topics/voice/README.md). */
export const ASK_WORDS: Record<string, string> = {}

/** An answer's text as Markdown, with any raw HTML in it shown as text. */
export function AskAnswerText(props: { text: string; streaming: boolean }) {
  void props
  return null
}

/** Ask about this, for one lesson in one encounter. */
export function AskAbout(props: {
  course: string
  page: api.Block
  encounterId: string
}) {
  void props
  return null
}
