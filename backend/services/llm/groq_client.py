import json
import os
import re
from functools import lru_cache
from typing import Any, Dict, Generator, List, Optional, Sequence

from groq import Groq

DEFAULT_GROQ_MODEL = "qwen/qwen3.8-27b"
_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>\s*", re.DOTALL)
_THINK_END = "</think>"


def get_groq_api_key() -> Optional[str]:
    """The Groq API key from the environment (`GroqAPI` or `GROQ_API_KEY`)."""
    key = os.getenv("GroqAPI") or os.getenv("GROQ_API_KEY")
    return key.strip() if key and key.strip() else None


def get_default_groq_model() -> str:
    model = os.getenv("GROQ_MODEL", DEFAULT_GROQ_MODEL).strip()
    return model or DEFAULT_GROQ_MODEL


@lru_cache(maxsize=4)
def get_groq_client(api_key: Optional[str] = None) -> Groq:
    """Create a cached Groq client using GroqAPI from .env."""
    resolved_key = api_key or get_groq_api_key()
    if not resolved_key:
        raise ValueError("GroqAPI is missing in .env")
    return Groq(api_key=resolved_key)


def _clean_response_text(text: str) -> str:
    return _THINK_BLOCK_RE.sub("", text or "").strip()


def _usage_dict(usage_obj: Any) -> Optional[Dict[str, int]]:
    if usage_obj is None:
        return None
    return {
        "prompt_tokens": int(getattr(usage_obj, "prompt_tokens", 0) or 0),
        "completion_tokens": int(getattr(usage_obj, "completion_tokens", 0) or 0),
        "total_tokens": int(getattr(usage_obj, "total_tokens", 0) or 0),
    }


def _chunk_usage(chunk: Any) -> Optional[Dict[str, int]]:
    """Token counts carried by a streamed chunk, if any.

    Groq sends them once, on the last chunk, in x_groq.usage; OpenAI-style responses
    put them in usage. Every other chunk has neither.
    """
    usage_obj = getattr(chunk, "usage", None)
    if usage_obj is None:
        usage_obj = getattr(getattr(chunk, "x_groq", None), "usage", None)
    return _usage_dict(usage_obj)


class GroqLLMService:
    """Wrapper around Groq Chat Completions API (defaulting to qwen/qwen3.8-27b)."""

    def __init__(
        self,
        model: Optional[str] = None,
        api_key: Optional[str] = None,
        client: Optional[Groq] = None,
    ) -> None:
        self.default_model = model or get_default_groq_model()
        self._api_key = api_key
        self._client = client

    def is_configured(self) -> bool:
        return self._client is not None or get_groq_api_key() is not None

    def _get_client(self) -> Groq:
        if self._client is not None:
            return self._client
        return get_groq_client(self._api_key)

    def chat(
        self,
        messages: Sequence[Dict[str, str]],
        model: Optional[str] = None,
        temperature: float = 0.3,
        max_tokens: int = 1024,
        top_p: float = 1.0,
    ) -> Dict[str, Any]:
        """Call Groq chat completions API and return text, model, and token usage."""
        target_model = (model or self.default_model).strip() or DEFAULT_GROQ_MODEL
        client = self._get_client()
        completion = client.chat.completions.create(
            model=target_model,
            messages=list(messages),
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
        )
        raw_content = completion.choices[0].message.content or ""
        return {
            "content": _clean_response_text(raw_content),
            "model": getattr(completion, "model", target_model),
            "usage": _usage_dict(getattr(completion, "usage", None)),
        }

    def complete(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        model: Optional[str] = None,
        temperature: float = 0.3,
        max_tokens: int = 1024,
    ) -> str:
        """Convenience helper for single-prompt completion."""
        messages: List[Dict[str, str]] = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": prompt})
        res = self.chat(
            messages=messages,
            model=model,
            temperature=temperature,
            max_tokens=max_tokens,
        )
        return res["content"]

    def stream_chat(
        self,
        messages: Sequence[Dict[str, str]],
        model: Optional[str] = None,
        temperature: float = 0.3,
        max_tokens: int = 1024,
        top_p: float = 1.0,
    ) -> Generator[str, None, None]:
        """Stream Groq chat completions as Server-Sent Events (SSE).

        Yields newline-terminated SSE lines:
          - ``data: {"delta": "<token>"}\\n\\n``  for each streamed token
          - ``data: {"done": true, "model": "...", "usage": {...}}\\n\\n``  final event
          - ``data: [DONE]\\n\\n``  sentinel that closes the EventSource
        """
        target_model = (model or self.default_model).strip() or DEFAULT_GROQ_MODEL
        client = self._get_client()

        # Reasoning models wrap their thinking in <think>…</think>, which is dropped as it streams.
        # Only the last few characters are kept, in case the closing tag spans two tokens.
        in_think = False
        tail = ""
        usage: Optional[Dict[str, int]] = None

        def text_event(text: str) -> str:
            return f"data: {json.dumps({'delta': text})}\n\n"

        with client.chat.completions.create(
            model=target_model,
            messages=list(messages),
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
            stream=True,
        ) as stream:
            for chunk in stream:
                usage = _chunk_usage(chunk) or usage  # arrives on the last chunk
                if not chunk.choices:
                    continue  # usage-only chunks carry no text
                delta = chunk.choices[0].delta
                token = getattr(delta, "content", None) or ""
                if not token:
                    continue

                if not in_think and "<think>" in token:
                    before, _, token = token.partition("<think>")
                    if before.strip():
                        yield text_event(before)
                    in_think, tail = True, ""
                if in_think:
                    window = tail + token
                    end = window.find(_THINK_END)
                    if end == -1:
                        tail = window[-(len(_THINK_END) - 1):]
                        continue
                    in_think, token = False, window[end + len(_THINK_END):]
                    if not token.strip():
                        continue
                yield text_event(token)

            yield f"data: {json.dumps({'done': True, 'model': target_model, 'usage': usage})}\n\n"
            yield "data: [DONE]\n\n"
