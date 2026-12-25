import uuid
from datetime import datetime

from pydantic import BaseModel, Field


class AgentResponse(BaseModel):
    """One machine's ffd login, named after the machine."""
    id: uuid.UUID
    name: str
    connected_at: datetime


class AgentTokenResponse(BaseModel):
    agent: AgentResponse
    token: str  # shown once; only its hash is stored


class AgentName(BaseModel):
    name: str = Field(min_length=1, max_length=100)
