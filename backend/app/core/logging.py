"""Application logging with secret scrubbing."""

from __future__ import annotations

import logging
from logging.handlers import RotatingFileHandler

from app.core.config import LOGS_DIR, ensure_data_directories, scrub_secrets


class SecretScrubbingFilter(logging.Filter):
    """Ensure API keys and tokens never appear in application logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = scrub_secrets(record.msg)
        if record.args:
            if isinstance(record.args, tuple):
                record.args = tuple(
                    scrub_secrets(a) if isinstance(a, str) else a for a in record.args
                )
            elif isinstance(record.args, dict):
                record.args = {
                    k: scrub_secrets(v) if isinstance(v, str) else v
                    for k, v in record.args.items()
                }
        return True


def setup_logging() -> logging.Logger:
    """Configure application logger with file rotation and secret redaction."""
    ensure_data_directories()
    logger = logging.getLogger("hackathon_ai")
    if logger.handlers:
        return logger

    logger.setLevel(logging.INFO)
    formatter = logging.Formatter(
        "%(asctime)s | %(levelname)s | %(name)s | %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    scrub_filter = SecretScrubbingFilter()

    file_handler = RotatingFileHandler(
        LOGS_DIR / "hackathon_ai.log",
        maxBytes=5 * 1024 * 1024,
        backupCount=3,
        encoding="utf-8",
    )
    file_handler.setFormatter(formatter)
    file_handler.addFilter(scrub_filter)

    console_handler = logging.StreamHandler()
    console_handler.setFormatter(formatter)
    console_handler.addFilter(scrub_filter)

    logger.addHandler(file_handler)
    logger.addHandler(console_handler)
    return logger


logger = setup_logging()
