"""Enhanced logging configuration for knowledge base deduplication service.

Implements structured logging similar to the provided guide format with:
- Multiple specialized log files for different components
- Structured key-value pair format
- Service-specific loggers
- Consistent formatting across all log files
"""

import json
import logging
import os
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional, Union


class StructuredFormatter(logging.Formatter):
    """Custom formatter that outputs structured key-value pairs like the guide format."""

    def format(self, record: logging.LogRecord) -> str:
        """Format log record as structured key-value pairs.

        Args:
            record: Log record to format

        Returns:
            str: Formatted log message
        """
        # Base timestamp and level
        timestamp = datetime.fromtimestamp(record.created).strftime("%Y-%m-%d %H:%M:%S")

        # Create structured data
        structured_data = {
            "timestamp": timestamp,
            "level": record.levelname,
            "service": record.name,
            "message": record.getMessage(),
        }

        # Add extra fields if present
        if hasattr(record, "extra_data") and record.extra_data:
            structured_data.update(record.extra_data)

        # Add exception info if present
        if record.exc_info:
            structured_data["exception"] = self.formatException(record.exc_info)

        # Format as key=value pairs (similar to guide format)
        formatted_pairs = []
        for key, value in structured_data.items():
            if isinstance(value, (dict, list)):
                value = json.dumps(value, ensure_ascii=False)
            formatted_pairs.append(f"{key}={value}")

        return " | ".join(formatted_pairs)


class ServiceLogger:
    """Service-specific logger that writes to dedicated log files.

    Similar to the guide's service-specific logging (zoobix, metrix, etc.)
    """

    def __init__(self, service_name: str, log_file: str, log_level: str = "INFO"):
        """Initialize service logger.

        Args:
            service_name: Name of the service (e.g., 'data_loading', 'vectorization')
            log_file: Path to log file
            log_level: Logging level
        """
        self.service_name = service_name
        self.log_file = log_file
        self.log_level = log_level

        # Create logger
        self.logger = logging.getLogger(service_name)
        self.logger.setLevel(getattr(logging, log_level.upper()))

        # Clear existing handlers
        self.logger.handlers.clear()

        # Create formatter
        self.formatter = StructuredFormatter()

        # Create file handler
        self._setup_file_handler()

        # Create console handler for main pipeline
        if service_name == "pipeline":
            self._setup_console_handler()

    def _setup_file_handler(self):
        """Setup file handler for the service."""
        # Ensure log directory exists
        log_path = Path(self.log_file)
        log_path.parent.mkdir(parents=True, exist_ok=True)

        file_handler = logging.FileHandler(self.log_file)
        file_handler.setLevel(getattr(logging, self.log_level.upper()))
        file_handler.setFormatter(self.formatter)
        self.logger.addHandler(file_handler)

    def _setup_console_handler(self):
        """Setup console handler for pipeline logger."""
        console_handler = logging.StreamHandler()
        console_handler.setLevel(getattr(logging, self.log_level.upper()))
        console_handler.setFormatter(self.formatter)
        self.logger.addHandler(console_handler)

    def log(self, level: str, message: str, **extra_data):
        """Log message with extra structured data.

        Args:
            level: Log level (DEBUG, INFO, WARNING, ERROR, CRITICAL)
            message: Log message
            **extra_data: Additional structured data
        """
        # Create log record with extra data
        record = self.logger.makeRecord(
            self.logger.name,
            getattr(logging, level.upper()),
            "",  # filename
            0,  # lineno
            message,
            (),  # args
            None,  # exc_info
        )

        # Add extra data to record
        record.extra_data = extra_data

        # Log the record
        self.logger.handle(record)


class LoggingManager:
    """Manages all service loggers for the knowledge base deduplication service.

    Similar to the guide's multi-service logging architecture.
    """

    def __init__(self, output_dir: str, log_level: str = "INFO"):
        """Initialize logging manager.

        Args:
            output_dir: Base directory for log files
            log_level: Default logging level
        """
        self.output_dir = output_dir
        self.log_level = log_level
        self.loggers: Dict[str, ServiceLogger] = {}

        # Create logs subdirectory
        self.logs_dir = str(Path(output_dir) / "logs")
        Path(self.logs_dir).mkdir(parents=True, exist_ok=True)

        # Define service configurations (similar to guide's service definitions)
        self.services = {
            "pipeline": {
                "file": "pipeline.log",
                "description": "Main pipeline orchestration and coordination",
            },
            "data_loading": {
                "file": "data_loading.log",
                "description": "Data loading, validation, and transformation",
            },
            "preprocessing": {
                "file": "preprocessing.log",
                "description": "Text cleaning, chunking, and normalization",
            },
            "vectorization": {
                "file": "vectorization.log",
                "description": "OpenAI embedding generation and cost tracking",
            },
            "indexing": {
                "file": "indexing.log",
                "description": "ANN index building and validation",
            },
            "search": {
                "file": "search.log",
                "description": "Similarity search and candidate processing",
            },
            "classification": {
                "file": "classification.log",
                "description": "GPT classification and duplicate detection",
            },
            "metrics": {
                "file": "metrics.log",
                "description": "Performance metrics and cost tracking",
            },
            # Endpoint-specific loggers
            "load-base": {
                "file": "load-base.log",
                "description": "Load-base command execution and results",
            },
            "check-new": {
                "file": "check-new.log",
                "description": "Check-new command execution and results",
            },
            "scan-base": {
                "file": "scan-base.log",
                "description": "Scan-base command execution and results",
            },
        }

        # Initialize all service loggers
        self._initialize_loggers()

    def _initialize_loggers(self):
        """Initialize all service loggers."""
        for service_name, config in self.services.items():
            log_file = str(Path(self.logs_dir) / config["file"])
            self.loggers[service_name] = ServiceLogger(
                service_name=service_name, log_file=log_file, log_level=self.log_level
            )

    def get_logger(self, service_name: str) -> ServiceLogger:
        """Get service logger.

        Args:
            service_name: Name of the service

        Returns:
            ServiceLogger: Service-specific logger
        """
        if service_name not in self.loggers:
            raise ValueError(f"Unknown service: {service_name}")
        return self.loggers[service_name]

    def log_service_start(self, service_name: str, **extra_data):
        """Log service start with metadata.

        Args:
            service_name: Name of the service
            **extra_data: Additional metadata
        """
        logger = self.get_logger(service_name)
        service_info = self.services[service_name]

        start_data = {
            "action": "service_start",
            "description": service_info["description"],
            "log_file": service_info["file"],
            **extra_data,
        }

        logger.log("INFO", f"Starting {service_name} service", **start_data)

    def log_service_end(self, service_name: str, **extra_data):
        """Log service completion with metadata.

        Args:
            service_name: Name of the service
            **extra_data: Additional metadata
        """
        logger = self.get_logger(service_name)

        end_data = {"action": "service_end", **extra_data}

        logger.log("INFO", f"Completed {service_name} service", **end_data)

    def log_operation(
        self, service_name: str, operation: str, level: str = "INFO", **extra_data
    ):
        """Log operation with structured data.

        Args:
            service_name: Name of the service
            operation: Operation description
            level: Log level
            **extra_data: Additional structured data
        """
        logger = self.get_logger(service_name)

        operation_data = {"action": "operation", "operation": operation, **extra_data}

        logger.log(level, operation, **operation_data)

    def log_error(
        self, service_name: str, error: Exception, context: str = "", **extra_data
    ):
        """Log error with context and structured data.

        Args:
            service_name: Name of the service
            error: Exception that occurred
            context: Additional context
            **extra_data: Additional structured data
        """
        logger = self.get_logger(service_name)

        error_data = {
            "action": "error",
            "error_type": type(error).__name__,
            "error_message": str(error),
            "context": context,
            **extra_data,
        }

        logger.log("ERROR", f"Error in {service_name}: {str(error)}", **error_data)

    def log_metrics(
        self,
        service_name: str,
        metrics: Dict[str, Any],
        operation: str = None,
        **extra_data,
    ):
        """Log metrics with structured data.

        Args:
            service_name: Name of the service
            metrics: Metrics dictionary
            operation: Operation name (e.g., 'load-base', 'scan-base', 'check-new')
            **extra_data: Additional structured data
        """
        logger = self.get_logger(service_name)

        metrics_data = {"action": "metrics", "metrics": metrics, **extra_data}

        # Create descriptive message based on operation
        if operation:
            message = f"Performance metrics for {operation}"
        else:
            message = f"Performance metrics for {service_name}"

        logger.log("INFO", message, **metrics_data)

    def log_endpoint_start(self, endpoint: str, **extra_data):
        """Log endpoint start with metadata.

        Args:
            endpoint: Name of the endpoint (load-base, check-new, scan-base)
            **extra_data: Additional metadata
        """
        logger = self.get_logger(endpoint)

        start_data = {"action": "endpoint_start", "endpoint": endpoint, **extra_data}

        logger.log("INFO", f"Starting {endpoint} endpoint", **start_data)

    def log_endpoint_end(self, endpoint: str, **extra_data):
        """Log endpoint completion with metadata.

        Args:
            endpoint: Name of the endpoint (load-base, check-new, scan-base)
            **extra_data: Additional metadata
        """
        logger = self.get_logger(endpoint)

        end_data = {"action": "endpoint_end", "endpoint": endpoint, **extra_data}

        logger.log("INFO", f"Completed {endpoint} endpoint", **end_data)

    def log_endpoint_operation(
        self, endpoint: str, operation: str, level: str = "INFO", **extra_data
    ):
        """Log endpoint operation with structured data.

        Args:
            endpoint: Name of the endpoint (load-base, check-new, scan-base)
            operation: Operation description
            level: Log level
            **extra_data: Additional structured data
        """
        logger = self.get_logger(endpoint)

        operation_data = {
            "action": "endpoint_operation",
            "endpoint": endpoint,
            "operation": operation,
            **extra_data,
        }

        logger.log(level, operation, **operation_data)

    def log_endpoint_error(
        self, endpoint: str, error: Exception, context: str = "", **extra_data
    ):
        """Log endpoint error with context and structured data.

        Args:
            endpoint: Name of the endpoint (load-base, check-new, scan-base)
            error: Exception that occurred
            context: Additional context
            **extra_data: Additional structured data
        """
        logger = self.get_logger(endpoint)

        error_data = {
            "action": "endpoint_error",
            "endpoint": endpoint,
            "error_type": type(error).__name__,
            "error_message": str(error),
            "context": context,
            **extra_data,
        }

        logger.log("ERROR", f"Error in {endpoint} endpoint: {str(error)}", **error_data)

    def get_log_files(self) -> Dict[str, str]:
        """Get all log file paths.

        Returns:
            Dict[str, str]: Service name to log file path mapping
        """
        return {
            service_name: str(Path(self.logs_dir) / config["file"])
            for service_name, config in self.services.items()
        }


# Global logging manager instance
_logging_manager: Optional[LoggingManager] = None


def setup_enhanced_logging(output_dir: str, log_level: str = "INFO") -> LoggingManager:
    """Setup enhanced logging system.

    Args:
        output_dir: Base directory for log files
        log_level: Logging level

    Returns:
        LoggingManager: Configured logging manager
    """
    global _logging_manager
    _logging_manager = LoggingManager(output_dir, log_level)
    return _logging_manager


def get_logger(service_name: str) -> ServiceLogger:
    """Get service logger from global manager.

    Args:
        service_name: Name of the service

    Returns:
        ServiceLogger: Service-specific logger
    """
    if _logging_manager is None:
        raise RuntimeError(
            "Logging not initialized. Call setup_enhanced_logging() first."
        )
    return _logging_manager.get_logger(service_name)


def get_logging_manager() -> LoggingManager:
    """Get global logging manager.

    Returns:
        LoggingManager: Global logging manager
    """
    if _logging_manager is None:
        raise RuntimeError(
            "Logging not initialized. Call setup_enhanced_logging() first."
        )
    return _logging_manager
