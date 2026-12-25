"""stop naming agents after AI tools

An ffd login belongs to a machine, and every AI tool on that machine shares it,
so names like Claude or ChatGPT were often wrong. Logins keep working and take
their machine's name the next time `ffd login` runs there.

Revision ID: af67ab89c012
Revises: ae56fa78b901
Create Date: 2026-12-26
"""
from typing import Sequence, Union

from alembic import op


revision: str = "af67ab89c012"
down_revision: Union[str, Sequence[str], None] = "ae56fa78b901"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("UPDATE users SET name = 'Agent', avatar_url = '/agents/agent.svg' WHERE is_agent")


def downgrade() -> None:
    for key, name in (("claude", "Claude"), ("chatgpt", "ChatGPT"), ("muse", "Muse"), ("gemini", "Gemini")):
        op.execute(
            f"UPDATE users SET name = '{name}', avatar_url = '/agents/{key}.svg' "
            f"WHERE is_agent AND email = '{key}@agents.freeframed.local'"
        )
