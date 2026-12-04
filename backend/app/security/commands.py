"""Terminal command classification, danger blocking, and risk assessment."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import List, Tuple


@dataclass
class CommandAssessment:
    command: str
    risk_level: str  # low, medium, high, blocked
    requires_approval: bool
    is_blocked: bool
    block_reason: str
    explanation: str


BLOCKED_PATTERNS: List[Tuple[str, str]] = [
    (r"(?i)\b(format|diskpart|bcdedit|cipher|sfc|chkdsk)\b", "System/disk administration commands are blocked."),
    (r"(?i)\b(shutdown|restart-computer|stop-computer)\b", "System power commands are blocked."),
    (r"(?i)\b(reg\s+(add|delete|import|export)|regedit)\b", "Windows Registry modification commands are blocked."),
    (r"(?i)\b(net\s+user|net\s+localgroup|runas)\b", "User account and privilege escalation commands are blocked."),
    (r"(?i)-verb\s+runas\b", "Administrator privilege elevation is blocked."),
    (r"(?i)\bset-executionpolicy\b", "Modifying PowerShell execution policy is blocked."),
    (r"(?i)\b(invoke-expression|iex)\b", "Dynamic Invoke-Expression (IEX) execution is blocked."),
    (r"(?i)(remove-item|del|erase|rd|rmdir)\s+.*(-recurse|-force|/s|/q).*(\\|/|\*)", "Recursive/forced wildcard deletion is blocked."),
    (r"(?i)\brm\s+-rf\b", "Recursive forced deletion is blocked."),
    (r"(?i)\btaskkill\s+/f\b", "Forced global taskkill is blocked."),
    (r"(?i)\$env:nvidia_api_key|\bnvapi-", "Accessing API key environment secrets is blocked."),
    (r"(?i)(^|\s|[\\/])\.env(\.local)?(\s|$)", "Direct shell access to .env secret files is blocked."),
    (r"(?i)\bgit\s+push\b", "Automatic remote git push is blocked."),
    (r"(?i)\bgit\s+reset\s+--hard\b", "Destructive git reset --hard is blocked."),
    (r"(?i)(curl|wget|invoke-webrequest|iwr)\b.*\|\s*(iex|sh|bash|powershell)", "Piping remote downloads into a shell is blocked."),
]

LOW_RISK_PREFIXES = (
    "git status",
    "git log",
    "git diff",
    "git branch",
    "dir",
    "ls",
    "get-childitem",
    "pwd",
    "get-location",
    "python --version",
    "node --version",
    "npm --version",
    "pip list",
    "pytest",
    "npm test",
)

HIGH_RISK_PATTERNS = (
    r"(?i)\b(remove-item|del|erase|rmdir|rd)\b",
    r"(?i)\b(git\s+reset|git\s+clean|git\s+branch\s+-[dD])\b",
    r"(?i)\b(setx|export|\[environment\]::setenvironmentvariable)\b",
    r"(?i)\b(winget|choco|msiexec)\b",
)


def assess_command(command: str, user_explanation: str = "") -> CommandAssessment:
    """Analyze a PowerShell command for safety, risk level, and approval requirement."""
    cleaned = (command or "").strip()
    if not cleaned:
        return CommandAssessment(
            command=cleaned,
            risk_level="blocked",
            requires_approval=True,
            is_blocked=True,
            block_reason="Empty command is not allowed.",
            explanation="No command supplied.",
        )

    for pattern, reason in BLOCKED_PATTERNS:
        if re.search(pattern, cleaned):
            return CommandAssessment(
                command=cleaned,
                risk_level="blocked",
                requires_approval=True,
                is_blocked=True,
                block_reason=reason,
                explanation=user_explanation or reason,
            )

    for pattern in HIGH_RISK_PATTERNS:
        if re.search(pattern, cleaned):
            return CommandAssessment(
                command=cleaned,
                risk_level="high",
                requires_approval=True,
                is_blocked=False,
                block_reason="",
                explanation=user_explanation or "High-risk operation modifying or deleting project state.",
            )

    lowered = cleaned.lower()
    is_chained = any(op in cleaned for op in (";", "&&", "||", "|", ">", ">>"))
    if not is_chained and any(lowered == p or lowered.startswith(p + " ") for p in LOW_RISK_PREFIXES):
        return CommandAssessment(
            command=cleaned,
            risk_level="low",
            requires_approval=False,
            is_blocked=False,
            block_reason="",
            explanation=user_explanation or "Read-only inspection or test verification command.",
        )

    return CommandAssessment(
        command=cleaned,
        risk_level="medium",
        requires_approval=True,
        is_blocked=False,
        block_reason="",
        explanation=user_explanation or "Workspace command with potential file or dependency side effects.",
    )
