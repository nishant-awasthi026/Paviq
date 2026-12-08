"""The numbers behind the studio's Metrics tab, by the owner's local days and hours.

A range is the last 7, 30 or 90 local days, today included. Deltas compare it with the
same length of time just before it, so a range that ends mid-afternoon is compared with
one that also ends mid-afternoon.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone, tzinfo
from typing import Any, Dict, Iterable, List, Optional, Tuple
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from services.metrics.keywords import extract_keywords
from services.metrics.store import (
    CONVERSATION_RETENTION_DAYS,
    FAST_ANSWER_MS,
    MetricsRepository,
    flatten_counters,
    iso,
    sum_counters,
)

RANGES = (7, 30, 90)
TOP_KEYWORDS = 12
TOP_GAPS = 6
TOP_PAGES = 8
RECENT_GAPS = 5
MAX_TOPIC_CONVERSATIONS = 5000   # topics, pages and gaps come from at most this many recent conversations
MAX_OFFSET_MINUTES = 14 * 60


def resolve_timezone(name: Optional[str], offset_minutes: int = 0) -> Tuple[tzinfo, str]:
    """The owner's time zone, by IANA name, or by UTC offset if the name is unknown here.

    Windows has no time zone database unless the tzdata package is installed; the offset
    the browser sends then stands in (exact everywhere without daylight saving time).
    """
    if name:
        try:
            return ZoneInfo(name), name
        except (ZoneInfoNotFoundError, ValueError):
            pass
    offset = max(-MAX_OFFSET_MINUTES, min(MAX_OFFSET_MINUTES, int(offset_minutes)))
    hours, minutes = divmod(abs(offset), 60)
    label = f"UTC{'+' if offset >= 0 else '-'}{hours:02d}:{minutes:02d}"
    return timezone(timedelta(minutes=offset)), label


@dataclass
class Window:
    dates: List[date]       # local days in the range, oldest first
    start: datetime         # UTC: local midnight of the first day
    end: datetime           # UTC: now
    prev_start: datetime    # the comparison period, same length, just before
    prev_end: datetime


def _local_midnight(day: date, tz: tzinfo) -> datetime:
    return datetime.combine(day, time(0), tzinfo=tz).astimezone(timezone.utc)


def make_window(days: int, tz: tzinfo, now: datetime) -> Window:
    today = now.astimezone(tz).date()
    first = today - timedelta(days=days - 1)
    start = _local_midnight(first, tz)
    prev_start = _local_midnight(first - timedelta(days=days), tz)
    return Window(
        dates=[first + timedelta(days=i) for i in range(days)],
        start=start,
        end=now,
        prev_start=prev_start,
        prev_end=prev_start + (now - start),
    )


def _rate(part: int, whole: int) -> Optional[float]:
    return round(part / whole, 4) if whole else None


def summarize(flat: Dict[str, int]) -> Dict[str, Any]:
    tests = flat.get("tokens_preview", 0) + flat.get("tokens_playground", 0)
    visitors = flat.get("tokens_visitors", 0)
    waits = flat.get("waits", 0)
    return {
        "loads": flat.get("loads", 0),
        "opens": flat.get("opens", 0),
        "conversations": flat.get("conversations", 0),
        "questions": flat.get("questions", 0),
        "answered": flat.get("answered", 0),
        "unanswered": flat.get("unanswered", 0),
        "errors": flat.get("errors", 0),
        "helpful": flat.get("helpful", 0),
        "not_helpful": flat.get("not_helpful", 0),
        "person_requests": flat.get("person_requests", 0),
        "avg_wait_ms": round(flat.get("wait_ms", 0) / waits) if waits else None,
        "fast_answers": flat.get("started_fast", 0),
        "slow_answers": flat.get("started_slow", 0),
        "rateable_answers": flat.get("rateable", 0),
        "tokens": {
            "total": visitors + tests,
            "visitors": visitors,
            "tests": tests,
            "preview": flat.get("tokens_preview", 0),
            "playground": flat.get("tokens_playground", 0),
        },
    }


def engagement(totals: Dict[str, Any]) -> Dict[str, Optional[float]]:
    conversations = totals["conversations"]
    rated = totals["helpful"] + totals["not_helpful"]
    return {
        # Of the page views where the widget loaded, how many opened the chat
        "open_rate": _rate(totals["opens"], totals["loads"]),
        # Of the opened chats, how many asked something
        "start_rate": _rate(conversations, totals["opens"]),
        "questions_per_conversation": round(totals["questions"] / conversations, 2) if conversations else None,
        # Of the questions that got an answer, how many it answered from the documents
        # (the rest said it didn't have the information, or found no passages)
        "answered_rate": _rate(totals["answered"], totals["answered"] + totals["unanswered"]),
        # Of the answers visitors rated, how many they found helpful
        "satisfaction": _rate(totals["helpful"], rated),
        # Of the answers that offered thumbs, how many visitors rated at all
        "rated_rate": _rate(rated, totals["rateable_answers"]),
        # Of the timed answers, how many started within FAST_ANSWER_MS
        "fast_rate": _rate(totals["fast_answers"], totals["fast_answers"] + totals["slow_answers"]),
        "fast_answer_ms": FAST_ANSWER_MS,
        "tokens_per_conversation": round(totals["tokens"]["visitors"] / conversations) if conversations else None,
    }


def top_keywords(conversations: Iterable[Dict[str, Any]], limit: int = TOP_KEYWORDS) -> List[Dict[str, Any]]:
    """The topics most conversations mention. A conversation counts once per keyword.

    Two-word phrases need two conversations to be listed. A single word that only ever
    appears inside a listed phrase ("opening" in "opening hours") is left out.
    """
    counts: Counter = Counter()
    labels: Dict[str, Counter] = defaultdict(Counter)
    for doc in conversations:
        doc_labels = doc.get("labels") or {}
        for key in set(doc.get("keywords") or []):
            counts[key] += 1
            labels[key][doc_labels.get(key) or key] += 1

    phrases = [k for k in counts if " " in k and counts[k] >= 2]
    covered = {
        word
        for phrase in phrases
        for word in phrase.split(" ")
        if word in counts and counts[word] <= counts[phrase]
    }
    best = {
        k: labels[k].most_common(1)[0][0]
        for k in counts
        if k not in covered and (" " not in k or counts[k] >= 2)
    }
    ranked = sorted(best, key=lambda k: (-counts[k], " " not in k, best[k]))
    return [{"key": k, "label": best[k], "conversations": counts[k]} for k in ranked[:limit]]


def knowledge_gaps(conversations: Iterable[Dict[str, Any]], limit: int = TOP_GAPS) -> Dict[str, Any]:
    """What the documents should cover: the topics of the questions it couldn't answer.

    `conversations` come newest first; a gap's example is its latest question. Words that
    come from exactly the same questions ("park", "car" and "cafe" from one question about
    parking) make one gap, labelled in the question's word order, not one gap each.
    """
    questions: List[Dict[str, Any]] = []   # newest first
    asked_by: Dict[str, List[int]] = defaultdict(list)   # keyword -> the questions that use it, in order
    for doc in conversations:
        for text in reversed(doc.get("gaps") or []):
            pairs = extract_keywords(text)
            keywords = [key for key, _ in pairs]
            for key in dict.fromkeys(keywords):
                asked_by[key].append(len(questions))
            questions.append({"text": text, "keywords": keywords, "labels": dict(pairs)})
    gaps: List[Dict[str, Any]] = []
    by_questions: Dict[Tuple[int, ...], Dict[str, Any]] = {}
    # Each question counts once per topic, like a conversation does for the topic list
    for item in top_keywords(questions, limit=TOP_KEYWORDS * 4):
        asked = tuple(asked_by[item["key"]])
        gap = by_questions.get(asked)
        if gap is None:
            gap = by_questions[asked] = {
                "key": item["key"],
                "keys": [],
                "labels": [],
                "questions": len(asked),
                "example": questions[asked[0]]["text"],
                "_first": asked[0],
            }
            gaps.append(gap)
        gap["keys"].append(item["key"])
        gap["labels"].append(item["label"])
    for gap in gaps:
        example = questions[gap.pop("_first")]
        order = example["keywords"]
        ranked = sorted(zip(gap["keys"], gap["labels"]), key=lambda pair: order.index(pair[0]) if pair[0] in order else len(order))
        gap["keys"] = [key for key, _ in ranked]
        gap["key"] = gap["keys"][0]   # any of them finds the same questions
        gap["labels"] = _join_phrases(gap["keys"], dict(ranked), example)
        gap["label"] = " · ".join(gap["labels"])
    return {"items": gaps[:limit], "questions": len(questions), "recent": [q["text"] for q in questions[:RECENT_GAPS]]}


def _join_phrases(keys: List[str], labels: Dict[str, str], question: Dict[str, Any]) -> List[str]:
    """Two words of a gap that the question puts side by side read as their phrase: "opening hours"."""
    phrases = {
        tuple(key.split(" ")): question["labels"][key]
        for key in question["keywords"]
        if " " in key and all(word in keys for word in key.split(" "))
    }
    joined: List[str] = []
    used: set = set()
    for i, key in enumerate(keys):
        if key in used:
            continue
        pair = (key, keys[i + 1]) if i + 1 < len(keys) else None
        if pair in phrases and pair[1] not in used:
            joined.append(phrases[pair])
            used.update(pair)
        else:
            joined.append(labels[key])
            used.add(key)
    return joined


def top_pages(conversations: Iterable[Dict[str, Any]], limit: int = TOP_PAGES) -> List[Dict[str, Any]]:
    """The pages where most conversations started."""
    counts = Counter(doc["page"] for doc in conversations if doc.get("page"))
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    return [{"page": page, "conversations": count} for page, count in ranked[:limit]]


def _empty_day(day: date) -> Dict[str, Any]:
    return {
        "date": day.isoformat(),
        "loads": 0,
        "opens": 0,
        "conversations": 0,
        "questions": 0,
        "answered": 0,
        "unanswered": 0,
        "errors": 0,
        "visitor_tokens": 0,
        "test_tokens": 0,
    }


def build_report(
    repo: MetricsRepository,
    customer_id: str,
    days: int,
    tz: tzinfo,
    tz_label: str,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    window = make_window(days, tz, now)

    current: List[Tuple[datetime, Dict[str, Any]]] = []
    previous: List[Dict[str, Any]] = []
    for doc in repo.slots_between(customer_id, window.prev_start, window.end):
        at = datetime.fromisoformat(doc["slot"])
        if at >= window.start:
            current.append((at, doc))
        elif at < window.prev_end:
            previous.append(doc)

    daily = {day: _empty_day(day) for day in window.dates}
    heatmap = [[0] * 24 for _ in range(7)]  # [Monday..Sunday][hour 0..23]: questions asked
    for at, doc in current:
        local = at.astimezone(tz)
        flat = flatten_counters(doc)
        heatmap[local.weekday()][local.hour] += flat["questions"]
        day = daily.get(local.date())
        if day is None:
            continue
        for name in ("loads", "opens", "conversations", "questions", "answered", "unanswered", "errors"):
            day[name] += flat[name]
        day["visitor_tokens"] += flat["tokens_visitors"]
        day["test_tokens"] += flat["tokens_preview"] + flat["tokens_playground"]

    totals = summarize(sum_counters(doc for _, doc in current))
    series = list(daily.values())
    busiest_day = max(series, key=lambda d: d["conversations"])
    busiest_hour = max(
        ((weekday, hour) for weekday in range(7) for hour in range(24)),
        key=lambda cell: heatmap[cell[0]][cell[1]],
    )

    insights = repo.conversation_insights(customer_id, window.start, MAX_TOPIC_CONVERSATIONS)
    capped = len(insights) >= MAX_TOPIC_CONVERSATIONS
    settings = repo.get_settings(customer_id)
    minutes = settings.get("minutes_per_question")
    return {
        "range": {
            "days": days,
            "timezone": tz_label,
            "start": window.dates[0].isoformat(),
            "end": window.dates[-1].isoformat(),
        },
        "totals": totals,
        "previous": summarize(sum_counters(previous)),
        "engagement": engagement(totals),
        "daily": series,
        "heatmap": heatmap,
        "peak": {
            "day": (
                {"date": busiest_day["date"], "conversations": busiest_day["conversations"]}
                if busiest_day["conversations"]
                else None
            ),
            "hour": (
                {
                    "weekday": busiest_hour[0],
                    "hour": busiest_hour[1],
                    "questions": heatmap[busiest_hour[0]][busiest_hour[1]],
                }
                if heatmap[busiest_hour[0]][busiest_hour[1]]
                else None
            ),
        },
        "keywords": {
            "items": top_keywords(insights),
            "conversations": len(insights),
            "capped": capped,
        },
        "gaps": {**knowledge_gaps(insights), "capped": capped},
        "pages": {
            "items": top_pages(insights),
            "conversations": sum(1 for doc in insights if doc.get("page")),
            "capped": capped,
        },
        # The owner's estimate: each answered question saves their team this many minutes
        "settings": settings,
        "time_saved_minutes": round(totals["answered"] * minutes, 1) if minutes else None,
        "retention_days": CONVERSATION_RETENTION_DAYS,
        "generated_at": iso(now),
    }
