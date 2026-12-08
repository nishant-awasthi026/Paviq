"""Paviq's backend services. Settings come from backend/.env or the environment, read once here."""
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[1] / ".env")
