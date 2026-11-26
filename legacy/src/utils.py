"""Utility functions for knowledge base deduplication service.

Common helper functions used across the pipeline.
"""

import json
import logging
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Union

from .models import PipelineConfigModel


def setup_logging(
    log_level: str = "INFO", log_file: Optional[str] = None
) -> logging.Logger:
    """Setup logging configuration for the pipeline.

    Args:
        log_level: Logging level (DEBUG, INFO, WARNING, ERROR)
        log_file: Optional log file path

    Returns:
        logging.Logger: Configured logger
    """
    # Create logger
    logger = logging.getLogger("kb_dedup")
    logger.setLevel(getattr(logging, log_level.upper()))

    # Clear existing handlers
    logger.handlers.clear()

    # Create formatter
    formatter = logging.Formatter(
        "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
    )

    # Console handler
    console_handler = logging.StreamHandler()
    console_handler.setLevel(getattr(logging, log_level.upper()))
    console_handler.setFormatter(formatter)
    logger.addHandler(console_handler)

    # File handler (if specified)
    if log_file:
        # Ensure log directory exists
        log_path = Path(log_file)
        log_path.parent.mkdir(parents=True, exist_ok=True)

        file_handler = logging.FileHandler(log_file)
        file_handler.setLevel(getattr(logging, log_level.upper()))
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)

    return logger


def setup_enhanced_logging(output_dir: str, log_level: str = "INFO"):
    """Setup enhanced structured logging system.

    Args:
        output_dir: Base directory for log files
        log_level: Logging level

    Returns:
        LoggingManager: Configured logging manager
    """
    from .logging_config import setup_enhanced_logging as setup_enhanced

    return setup_enhanced(output_dir, log_level)


def load_config(config_path: str) -> PipelineConfigModel:
    """Load configuration from JSON file.

    Args:
        config_path: Path to configuration file

    Returns:
        Dict[str, Any]: Configuration dictionary
    """
    config_path = Path(config_path)

    if not config_path.exists():
        raise FileNotFoundError(f"Configuration file not found: {config_path}")

    try:
        with open(config_path, "r", encoding="utf-8") as f:
            config_data = json.load(f)

        return PipelineConfigModel.model_validate(config_data)

    except json.JSONDecodeError as e:
        raise ValueError(f"Invalid JSON in configuration file: {e}")
    except Exception as e:
        raise ValueError(f"Error loading configuration: {e}")


def save_config(
    config: Union[PipelineConfigModel, Dict[str, Any]], output_path: str
) -> None:
    """Save configuration to JSON file.

    Args:
        config: Configuration dictionary
        output_path: Path to save configuration
    """
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    if isinstance(config, PipelineConfigModel):
        payload: Dict[str, Any] = config.model_dump(mode="json")
    else:
        payload = config

    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, ensure_ascii=False)


def ensure_directory(path: str) -> None:
    """Ensure directory exists, create if it doesn't.

    Args:
        path: Directory path to ensure
    """
    Path(path).mkdir(parents=True, exist_ok=True)


def validate_environment() -> Dict[str, bool]:
    """Validate required environment variables and dependencies.

    Returns:
        Dict[str, bool]: Validation results for each requirement
    """
    results = {}

    # Check OpenAI API key
    results["openai_api_key"] = bool(os.getenv("OPENAI_API_KEY"))

    # Check AWS credentials (optional)
    results["aws_credentials"] = bool(
        os.getenv("AWS_ACCESS_KEY_ID") and os.getenv("AWS_SECRET_ACCESS_KEY")
    )

    # Check required Python packages
    try:
        import pandas

        results["pandas"] = True
    except ImportError:
        results["pandas"] = False

    try:
        import numpy

        results["numpy"] = True
    except ImportError:
        results["numpy"] = False

    try:
        import openai

        results["openai"] = True
    except ImportError:
        results["openai"] = False

    try:
        import annoy

        results["annoy"] = True
    except ImportError:
        results["annoy"] = False

    try:
        import bs4

        results["beautifulsoup4"] = True
    except ImportError:
        results["beautifulsoup4"] = False

    try:
        import html2text

        results["html2text"] = True
    except ImportError:
        results["html2text"] = False

    return results


def format_similarity_score(score: float) -> str:
    """Format similarity score for display.

    Args:
        score: Similarity score (0-1)

    Returns:
        str: Formatted score string
    """
    if score >= 0.9:
        return f"{score:.3f} (Very High)"
    elif score >= 0.8:
        return f"{score:.3f} (High)"
    elif score >= 0.7:
        return f"{score:.3f} (Medium)"
    elif score >= 0.6:
        return f"{score:.3f} (Low)"
    else:
        return f"{score:.3f} (Very Low)"


def create_canonical_pair_id(id1: str, id2: str) -> str:
    """Create canonical pair ID for deduplication.

    Args:
        id1: First solution ID
        id2: Second solution ID

    Returns:
        str: Canonical pair ID
    """
    # Sort IDs to ensure consistent ordering
    sorted_ids = sorted([id1, id2])
    return f"{sorted_ids[0]}_{sorted_ids[1]}"


def truncate_text(text: str, max_length: int, suffix: str = "...") -> str:
    """Truncate text to maximum length.

    Args:
        text: Text to truncate
        max_length: Maximum allowed length
        suffix: Suffix to add when truncating

    Returns:
        str: Truncated text
    """
    if not text or len(text) <= max_length:
        return text

    # Try to truncate at word boundary
    truncated = text[: max_length - len(suffix)]
    last_space = truncated.rfind(" ")

    if last_space > max_length * 0.8:  # If we can keep most of the text
        truncated = truncated[:last_space]

    return truncated + suffix


def get_file_size_mb(file_path: str) -> float:
    """Get file size in megabytes.

    Args:
        file_path: Path to file

    Returns:
        float: File size in MB
    """
    file_path = Path(file_path)
    if not file_path.exists():
        return 0.0

    return file_path.stat().st_size / (1024 * 1024)


def safe_json_dump(data: Any, file_path: str, **kwargs) -> None:
    """Safely dump data to JSON file with error handling.

    Args:
        data: Data to serialize
        file_path: Path to output file
        **kwargs: Additional arguments for json.dump
    """
    file_path = Path(file_path)
    file_path.parent.mkdir(parents=True, exist_ok=True)

    try:
        with open(file_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, **kwargs)
    except Exception as e:
        raise ValueError(f"Failed to save JSON file {file_path}: {e}")


def safe_json_load(file_path: str) -> Any:
    """Safely load data from JSON file with error handling.

    Args:
        file_path: Path to JSON file

    Returns:
        Any: Loaded data
    """
    file_path = Path(file_path)

    if not file_path.exists():
        raise FileNotFoundError(f"JSON file not found: {file_path}")

    try:
        with open(file_path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        raise ValueError(f"Failed to load JSON file {file_path}: {e}")


def chunk_list(lst: List[Any], chunk_size: int) -> List[List[Any]]:
    """Split a list into chunks of specified size.

    Args:
        lst: List to chunk
        chunk_size: Size of each chunk

    Returns:
        List[List[Any]]: List of chunks
    """
    return [lst[i : i + chunk_size] for i in range(0, len(lst), chunk_size)]


def get_memory_usage_mb() -> float:
    """Get current memory usage in megabytes.

    Returns:
        float: Memory usage in MB
    """
    try:
        import psutil

        process = psutil.Process()
        return process.memory_info().rss / (1024 * 1024)
    except ImportError:
        return 0.0
