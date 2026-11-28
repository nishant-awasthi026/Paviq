from fastapi import APIRouter

from services.knowledge_base.manager import KnowledgeBaseManager
from services.llm.groq_client import GroqLLMService

_default_llm_service = GroqLLMService()
_default_manager = KnowledgeBaseManager(llm_service=_default_llm_service)


def get_kb_manager() -> KnowledgeBaseManager:
    """FastAPI dependency returning the KnowledgeBaseManager singleton."""
    return _default_manager


def get_llm_service() -> GroqLLMService:
    """FastAPI dependency returning the shared Groq LLM service."""
    return _default_llm_service
