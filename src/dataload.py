"""Data loading module for knowledge base deduplication service.

Handles loading and validation of Freshdesk JSON dumps and new solutions.
"""

import json
import logging
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List

from pydantic import ValidationError

from .models import KnowledgeBaseDataset, KnowledgeBaseItem


class DataLoader:
    """Loads and validates knowledge base data from JSON files.

    Supports both Freshdesk dumps (with solution_id) and new solutions (without solution_id).
    All methods are static - no initialization needed.
    """

    logger = logging.getLogger(__name__)

    @staticmethod
    def load(data_path: str, raw_input: bool = False) -> KnowledgeBaseDataset:
        """Load and validate data from JSON file.

        Args:
            data_path: Path to JSON file containing knowledge base data
            raw_input: Whether to transform hierarchical data to flat format

        Returns:
            KnowledgeBaseDataset: Validated knowledge base data

        Raises:
            ValueError: If data doesn't match required schema
            FileNotFoundError: If data file doesn't exist
        """
        DataLoader.logger.info(f"Loading data from {data_path}")

        # Load raw data
        raw_data = DataLoader._load_from_local(data_path)

        if raw_input:
            from .data_transform import DataTransformer

            DataLoader.logger.info("Transforming hierarchical data to flat format")
            flat_df = DataTransformer.transform_hierarchical_to_flat(raw_data)
            raw_items = flat_df.to_dict("records")
        else:
            raw_items = raw_data

        # Validate schema to produce models
        validated_items = DataLoader.validate_schema(raw_items)
        dataset = KnowledgeBaseDataset(items=validated_items)

        DataLoader.logger.info(f"Successfully loaded {len(dataset)} items")
        return dataset

    @staticmethod
    def validate_schema(data: List[Dict[str, Any]]) -> List[KnowledgeBaseItem]:
        """Validate data against required schema and convert to models.

        Args:
            data: Raw data from JSON file

        Returns:
            List[KnowledgeBaseItem]: Validated data items

        Raises:
            ValueError: If validation fails
        """
        if not isinstance(data, list):
            raise ValueError("Data must be a list of objects")

        validated_items: List[KnowledgeBaseItem] = []
        errors: List[str] = []

        for i, item in enumerate(data):
            try:
                validated_items.append(KnowledgeBaseItem(**item))
            except ValidationError as exc:
                errors.append(f"Item {i}: {exc}")

        if errors:
            DataLoader.logger.error(f"Validation errors found: {len(errors)}")
            for error in errors[:10]:
                DataLoader.logger.error(error)
            if len(errors) > 10:
                DataLoader.logger.error(f"... and {len(errors) - 10} more errors")

            if len(errors) > len(data) * 0.5:
                raise ValueError(
                    f"Too many validation errors: {len(errors)} out of {len(data)} items"
                )

        DataLoader.logger.info(
            f"Validation completed: {len(validated_items)} valid items out of {len(data)}"
        )
        return validated_items

    @staticmethod
    def save(data: KnowledgeBaseDataset, output_path: str) -> None:
        """Save processed data to JSON file.

        Args:
            data: Processed dataset to save
            output_path: Path where to save the data
        """
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        records = [item.model_dump() for item in data.items]

        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(records, f, indent=2, ensure_ascii=False)

        DataLoader.logger.info(f"Data saved to {output_path}")

    @staticmethod
    def get_schema() -> Dict[str, Any]:
        """Get JSON schema for data validation.

        Returns:
            Dict: JSON schema definition
        """
        return {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["title", "description_text", "category"],
                "properties": {
                    "solution_id": {"type": "string", "minLength": 1},
                    "title": {"type": "string", "minLength": 1},
                    "description_text": {"type": "string", "minLength": 1},
                    "category": {"type": "string", "minLength": 1},
                    "folder": {"type": ["string", "null"]},
                },
                "additionalProperties": True,
            },
        }

    @staticmethod
    def _load_from_local(file_path: str) -> List[Dict[str, Any]]:
        """Load data from local file.

        Args:
            file_path: Path to local JSON file

        Returns:
            List[Dict]: Raw data from local file
        """
        file_path = Path(file_path)

        if not file_path.exists():
            raise FileNotFoundError(f"Data file not found: {file_path}")

        try:
            with open(file_path, "r", encoding="utf-8") as f:
                data = json.load(f)

            DataLoader.logger.info(
                f"Successfully loaded data from local file: {file_path}"
            )
            return data

        except json.JSONDecodeError as e:
            raise ValueError(f"Invalid JSON in file {file_path}: {e}")
        except Exception as e:
            raise ValueError(f"Error reading file {file_path}: {e}")

    @staticmethod
    def get_statistics(data: KnowledgeBaseDataset) -> Dict[str, Any]:
        """Get statistics about the loaded data.

        Args:
            data: Loaded dataset

        Returns:
            Dict[str, Any]: Data statistics
        """
        items = data.items

        title_lengths = [len(item.title) for item in items if item.title]
        description_lengths = [
            len(item.description_text) for item in items if item.description_text
        ]
        categories = [item.category for item in items if item.category]
        folders = [item.folder for item in items if item.folder]

        stats = {
            "total_items": len(items),
            "categories": len(set(categories)),
            "folders": len(set(folders)),
            "has_solution_ids": any(item.solution_id for item in items),
            "avg_title_length": (
                sum(title_lengths) / len(title_lengths) if title_lengths else 0
            ),
            "avg_description_length": (
                sum(description_lengths) / len(description_lengths)
                if description_lengths
                else 0
            ),
        }

        if categories:
            stats["category_distribution"] = dict(Counter(categories))

        return stats
