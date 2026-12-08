"""Did the assistant answer the visitor, or say it didn't have the information?

Retrieval can't tell: without a score threshold, the closest passages come back for any
question, and how high a "close" score is depends on the embedding model and on how much
the documents hold (a covered question can score below an unrelated one). The widget's
instructions (PUBLIC_CHAT_RULES) tell the model to say it doesn't have the information
when the documents don't contain the answer, so the answer itself is read instead.

English and Hindi phrasings are recognised. A refusal in another language counts as an
answer, so the share of unanswered questions is, if anything, too low.
"""
from __future__ import annotations

import re

LOOK_AT_CHARS = 240  # a refusal comes first; "I don't have" deep in a long answer is still an answer

_APOS = "['’]"
_DECLINED = re.compile(
    "|".join(
        (
            rf"\bI\s+(?:do\s+not|don{_APOS}t|did\s+not|didn{_APOS}t)\s+(?:have|find|see|know)\b",
            rf"\bI\s+(?:could\s+not|couldn{_APOS}t|cannot|can{_APOS}t)\s+(?:find|answer|provide|say)\b",
            rf"\bI(?:{_APOS}m|\s+am)\s+(?:not\s+able|unable)\s+to\s+(?:find|answer|provide|say)\b",
            rf"\b(?:there\s+is|there{_APOS}s|I\s+have)\s+no\s+(?:information|details|mention)\b",
            r"\bno\s+information\s+(?:about|on|regarding)\b",
            rf"\b(?:isn{_APOS}t|is\s+not|aren{_APOS}t|are\s+not)\s+(?:mentioned|covered|included|listed|specified)\b",
            r"\bnot\s+(?:in|part\s+of)\s+(?:the|my)\s+(?:information|context|documents?)\b",
            r"जानकारी\s+नहीं",
            r"पता\s+नहीं",
            r"\b(?:jaankari|jankari)\s+nahi",
            r"\bpata\s+nahi",
        )
    ),
    re.IGNORECASE,
)


def answer_declined(answer: str) -> bool:
    """True when the answer starts by saying the information isn't available."""
    return bool(_DECLINED.search((answer or "")[:LOOK_AT_CHARS]))
