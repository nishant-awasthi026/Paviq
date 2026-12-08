"""Topic keywords from visitors' questions, for the studio's Metrics tab.

Plain word counting, no model: lowercase the question, drop links, email addresses
and numbers, drop common words ("the", "how", "please"), and keep the rest as single
words and two-word phrases ("opening hours"). Each keyword has a key, which groups a
plural with its singular ("prices" and "price"), and a label, the words as typed.

    extract_keywords("What are your opening hours on Sundays?")
    -> [("opening", "opening"), ("hour", "hours"), ("sunday", "sundays"),
        ("opening hour", "opening hours")]
"""
from __future__ import annotations

import re
import unicodedata
from typing import Iterator, List, Tuple

MAX_WORDS = 8      # per question: single words, in the order typed
MAX_PHRASES = 4    # per question: two-word phrases
MIN_LENGTH = 3     # shorter words ("tv", "ok") are mostly noise
MAX_LENGTH = 24    # a longer "word" is a run of text with no spaces, like Chinese or a code

_URL = re.compile(r"(?:https?://|www\.)\S+", re.IGNORECASE)
_EMAIL = re.compile(r"\S+@\S+")
_JOINERS = "'’-"
_ASCII_WORD = re.compile(r"[A-Za-z][A-Za-z'-]*")   # the same words as _tokens, for plain ASCII text

STOPWORDS = frozenset(
    """
    a about above across after again against all almost along also although always am among amongst
    an and another any anybody anyone anything anyway anywhere are aren't around as ask asked asking
    at available away
    back be became because become been before behind being below beside best better between beyond
    both but by
    can can't cannot could couldn't
    day did didn't do does doesn't doing don't done down during
    each either else enough etc even ever every everyone everything example explain
    few find first for from full further
    get gets getting give given gives go goes going gone good got great
    had hadn't has hasn't have haven't having he hello help her here hers herself hey hi him himself his
    how however
    i i'd i'll i'm i've if in info information instance into is isn't it it's its itself
    just
    keep kind know known
    last least less let let's like likely look looking lot lots
    made make makes making many may maybe me mean means might mine more most much must my myself
    near nearby nearest need needed needs never new next no nope nor not nothing now
    of off often ok okay on once one only onto or other others otherwise our ours ourselves out over own
    part per perhaps please pls plz possible pretty probably provide put
    question questions quite
    rather really regarding right
    said same say says see seem seems shall she should shouldn't show since so some somebody someone
    something sometimes somewhere soon sorry still such sure
    take tell telling than thank thanks that that's the their theirs them themselves then there
    there's these they they're thing things think this those though through thus to today together
    told too toward towards try trying
    under until up upon us use used uses using usually
    very via
    want wanted wants was wasn't way ways we we're we've well went were weren't what what's whatever
    when whenever where where's whether which while who who's whom whose why will with within without
    won't would wouldn't
    yeah yes yet you you'd you'll you're you've your yours yourself yourselves
    """.split()
    # Hindi, in Devanagari and in Latin letters, as many visitors in India write
    + """
    में है हैं का की के को से पर और क्या कैसे कब कहाँ कहां कौन कितना कितने कितनी मुझे मेरा मेरी मेरे
    आप आपका आपकी आपके यह वह ये वो हम तुम नहीं भी तो ही था थी थे हो होता होती होते कर करें करना करने
    चाहिए लिए बताओ बताइए बताएं सकते सकता सकती एक कुछ जो जब तक बहुत अगर या लेकिन किस किसी जी
    kya hai hain kaise kab kahan kaun kitna kitne kitni mujhe mera meri mere aap aapka aapki aapke
    yeh woh hum tum nahi nahin bhi toh tha thi hota hoti hote karo karna karne chahiye liye batao
    bataiye bataye sakte sakta sakti kuch jab tak bahut agar lekin kis kisi mein hoon haan accha acha
    theek thik bhai yahan wahan yaha waha din abhi
    """.split()
)


def _tokens(text: str) -> Iterator[str]:
    """Runs of letters (with their accents and vowel signs), joined by inner ' or -.

    A regex \\w would split Hindi and other scripts at vowel signs, so this reads
    Unicode categories instead: letters (L*) and marks (M*) make up words. Plain ASCII
    text, most questions, takes a regex that finds exactly the same words much faster.
    """
    if text.isascii():
        yield from _ASCII_WORD.findall(text)
        return
    word: List[str] = []
    for ch in text:
        if unicodedata.category(ch)[0] in "LM" or (ch in _JOINERS and word):
            word.append(ch)
            continue
        if word:
            yield "".join(word)
            word = []
    if word:
        yield "".join(word)


def _clean(token: str) -> str:
    token = token.replace("’", "'").strip(_JOINERS)
    if token.endswith("'s"):
        token = token[:-2]  # "company's" -> "company"
    return token


def keyword_key(word: str) -> str:
    """Group plurals with their singular: "prices" -> "price", "policies" -> "policy".

    Only for English-looking words; the key is never shown, so "series" -> "sery" is harmless.
    """
    if not word.isascii() or not word.isalpha():
        return word
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith(("ss", "us", "is")):
        return word[:-1]
    return word


def extract_keywords(question: str) -> List[Tuple[str, str]]:
    """(key, label) pairs for one question: words first, then two-word phrases. No repeats."""
    text = _EMAIL.sub(" ", _URL.sub(" ", question.lower()))
    # None marks a break (a common word or a dropped token), so phrases never span one
    sequence: List[str | None] = []
    for raw in _tokens(text):
        token = _clean(raw)
        keep = MIN_LENGTH <= len(token) <= MAX_LENGTH and token not in STOPWORDS
        sequence.append(token if keep else None)

    words: List[Tuple[str, str]] = []
    phrases: List[Tuple[str, str]] = []
    seen: set[str] = set()
    for i, token in enumerate(sequence):
        if token is None:
            continue
        key = keyword_key(token)
        if key not in seen and len(words) < MAX_WORDS:
            seen.add(key)
            words.append((key, token))
        following = sequence[i + 1] if i + 1 < len(sequence) else None
        if following is not None and len(phrases) < MAX_PHRASES:
            phrase_key = f"{key} {keyword_key(following)}"
            if phrase_key not in seen:
                seen.add(phrase_key)
                phrases.append((phrase_key, f"{token} {following}"))
    return words + phrases
