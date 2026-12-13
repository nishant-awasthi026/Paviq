/* Did the assistant answer, or say it didn't have the information?
   The same rule the server's Metrics use (backend/services/metrics/coverage.py), so a
   Playground answer marked KNOWLEDGE GAP is one Metrics would count as unanswered.
   Keep the two in step. */

const LOOK_AT_CHARS = 240 // a refusal comes first; "I don't have" deep in a long answer is still an answer
const APOS = "['’]"

const DECLINED = new RegExp(
  [
    `\\bI\\s+(?:do\\s+not|don${APOS}t|did\\s+not|didn${APOS}t)\\s+(?:have|find|see|know)\\b`,
    `\\bI\\s+(?:could\\s+not|couldn${APOS}t|cannot|can${APOS}t)\\s+(?:find|answer|provide|say)\\b`,
    `\\bI(?:${APOS}m|\\s+am)\\s+(?:not\\s+able|unable)\\s+to\\s+(?:find|answer|provide|say)\\b`,
    `\\b(?:there\\s+is|there${APOS}s|I\\s+have)\\s+no\\s+(?:information|details|mention)\\b`,
    `\\bno\\s+information\\s+(?:about|on|regarding)\\b`,
    `\\b(?:isn${APOS}t|is\\s+not|aren${APOS}t|are\\s+not)\\s+(?:mentioned|covered|included|listed|specified)\\b`,
    `\\bnot\\s+(?:in|part\\s+of)\\s+(?:the|my)\\s+(?:information|context|documents?)\\b`,
    "जानकारी\\s+नहीं",
    "पता\\s+नहीं",
    "\\b(?:jaankari|jankari)\\s+nahi",
    "\\bpata\\s+nahi",
  ].join("|"),
  "iu"
)

export function answerDeclined(answer: string) {
  return DECLINED.test((answer || "").slice(0, LOOK_AT_CHARS))
}
