import json
import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable, Dict, Generator, List, Optional, Sequence

from dotenv import load_dotenv
from groq import Groq

_ENV_PATH = Path(__file__).resolve().parents[2] / ".env"
load_dotenv(_ENV_PATH)

DEFAULT_GROQ_MODEL = "qwen/qwen3.8-27b"
_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>\s*", re.DOTALL)


def get_groq_api_key() -> Optional[str]:
    """Read the Groq API key from .env / environment (`GroqAPI` or `GROQ_API_KEY`)."""
    load_dotenv(_ENV_PATH)
    key = os.getenv("GroqAPI") or os.getenv("GROQ_API_KEY")
    return key.strip() if key and key.strip() else None


def get_default_groq_model() -> str:
    load_dotenv(_ENV_PATH)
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
        usage_obj = getattr(completion, "usage", None)
        usage = (
            {
                "prompt_tokens": getattr(usage_obj, "prompt_tokens", 0),
                "completion_tokens": getattr(usage_obj, "completion_tokens", 0),
                "total_tokens": getattr(usage_obj, "total_tokens", 0),
            }
            if usage_obj is not None
            else None
        )
        return {
            "content": _clean_response_text(raw_content),
            "model": getattr(completion, "model", target_model),
            "usage": usage,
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

        think_buf = ""         # accumulates potential <think>…</think> blocks
        in_think = False       # True while inside a <think> block
        full_text = ""         # full reconstructed answer (for cleaning at the end)

        with client.chat.completions.create(
            model=target_model,
            messages=list(messages),
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
            stream=True,
        ) as stream:
            for chunk in stream:
                if not chunk.choices:
                    continue  # usage-only chunks carry no text
                delta = chunk.choices[0].delta
                token = getattr(delta, "content", None) or ""
                if not token:
                    continue

                full_text += token

                # --- filter out <think>…</think> blocks on the fly ---
                if in_think:
                    think_buf += token
                    end_idx = think_buf.find("</think>")
                    if end_idx != -1:
                        # Flush anything after the closing tag
                        after = think_buf[end_idx + len("</think>"):]
                        think_buf = ""
                        in_think = False
                        if after.strip():
                            payload = json.dumps({"delta": after})
                            yield f"data: {payload}\n\n"
                    # still inside <think> — don't emit
                    continue

                if "<think>" in token:
                    before, _, rest = token.partition("<think>")
                    if before.strip():
                        payload = json.dumps({"delta": before})
                        yield f"data: {payload}\n\n"
                    # check if </think> is in same token
                    end_idx = rest.find("</think>")
                    if end_idx != -1:
                        after = rest[end_idx + len("</think>"):]
                        if after.strip():
                            payload = json.dumps({"delta": after})
                            yield f"data: {payload}\n\n"
                    else:
                        in_think = True
                        think_buf = rest
                    continue

                payload = json.dumps({"delta": token})
                yield f"data: {payload}\n\n"

            # --- final event with model + usage ---
            usage_obj = getattr(stream, "_response", None)
            # Groq SDK exposes usage on the final chunk via stream.get_final_usage()
            try:
                final_usage = stream.get_final_usage()
                usage = {
                    "prompt_tokens": getattr(final_usage, "prompt_tokens", 0),
                    "completion_tokens": getattr(final_usage, "completion_tokens", 0),
                    "total_tokens": getattr(final_usage, "total_tokens", 0),
                }
            except Exception:
                usage = None

            done_payload = json.dumps({"done": True, "model": target_model, "usage": usage})
            yield f"data: {done_payload}\n\n"
            yield "data: [DONE]\n\n"

    def as_caller(
        self,
        system_prompt: Optional[str] = None,
        model: Optional[str] = None,
        temperature: float = 0.2,
        max_tokens: int = 1024,
    ) -> Callable[[str], str]:
        """Return a Callable[[str], str] compatible with agentic_chunking and auto system prompts."""
        return lambda prompt: self.complete(
            prompt=prompt,
            system_prompt=system_prompt,
            model=model,
            temperature=temperature,
            max_tokens=max_tokens,
        )
