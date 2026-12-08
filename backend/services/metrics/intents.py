"""Did the visitor ask to reach a person instead of the assistant?

How often visitors ask for a human, a phone number or a way to get in touch tells the
owner whether their website needs clearer contact details, or live support next to the
assistant. Read from the question's words: English, and Hindi in Devanagari and in Latin
letters. Another language's request isn't recognised, so the count is, if anything, low.
"""
from __future__ import annotations

import re

_PERSON = r"(?:human|person|people|agent|representative|rep|someone|somebody|staff|team|manager|owner|support)"
_ASKED_FOR_PERSON = re.compile(
    "|".join(
        (
            # "talk to a real person", "speak with someone", "chat with your team"
            rf"\b(?:talk|speak|chat)\s+(?:to|with)\s+(?:a\s+|an\s+|the\s+|your\s+|some\s+)?(?:real\s+|live\s+)?{_PERSON}\b",
            r"\b(?:real|live)\s+(?:human|person|agent)\b",
            r"\bhuman\s+(?:agent|support|help|being)\b",
            r"\bcustomer\s+(?:care|service|support)\b",
            r"\bcontact\s+(?:you|your|someone|support|number|details|info)\b",
            r"\b(?:phone|mobile|contact|whatsapp|helpline)\s+(?:number|no\b)",
            r"\b(?:call|ring)\s+(?:you|me\s+back|back)\b",
            r"\bcall\s*back\b",
            r"\bget\s+in\s+touch\b",
            r"\breach\s+(?:you|your\s+team|someone|a\s+person)\b",
            # Hindi in Latin letters: "kisi se baat karni hai", "call karo", "number do"
            r"\b(?:kisi|insaan|insan|aadmi|banda)\s+se\s+baat\b",
            r"\bbaat\s+(?:karni|karna|karwa|karao|karwao|karwaiye)\b",
            r"\bcall\s+(?:karo|kare|karein|karna|kijiye)\b",
            r"\b(?:number|contact)\s+(?:do|dijiye|dena|bhejo|chahiye)\b",
            # Devanagari
            r"बात\s+कर",
            r"संपर्क",
            r"कॉल\s+कर",
            r"नंबर\s+(?:दो|दीजिए|दें|चाहिए)",
        )
    ),
    re.IGNORECASE,
)


def asked_for_person(question: str) -> bool:
    """True when the visitor asks to talk to a person, or for a way to contact the business."""
    return bool(_ASKED_FOR_PERSON.search(question or ""))
