"""Data transformation utilities for knowledge base deduplication service.

Handles conversion between different input data formats to the standard flat DataFrame format.
"""

import json
import logging
from typing import List, Dict, Any, Optional
from pathlib import Path
import pandas as pd


class DataTransformer:
    """Transforms hierarchical JSON data into flat DataFrame format.

    All methods are static - no initialization needed.
    """

    logger = logging.getLogger(__name__)

    @staticmethod
    def transform_hierarchical_to_flat(
        data: List[Dict[str, Any]],
        solution_id_field: str = "solutionId",
        title_field: str = "title",
        description_field: str = "description_text",
        category_field: str = "category",
        folder_field: str = "folder",
    ) -> pd.DataFrame:
        """Transform hierarchical JSON data into flat DataFrame.

        Args:
            data: List of category objects with nested folders and solutions
            solution_id_field: Field name for solution ID in the data
            title_field: Field name for title in the data
            description_field: Field name for description in the data
            category_field: Field name for category in the data
            folder_field: Field name for folder in the data

        Returns:
            pd.DataFrame: Flattened data with columns: solution_id, title, solution_text, category, folder
        """
        rows = []

        for category in data:
            category_name = category.get("name", "")

            # Extract top-level solutions
            for solution in category.get("solutions", []):
                rows.append(
                    DataTransformer._create_solution_row(
                        solution,
                        category_name,
                        None,
                        solution_id_field,
                        title_field,
                        description_field,
                        category_field,
                        folder_field,
                    )
                )

            # Extract solutions from folders (recursively)
            for folder in category.get("folders", []):
                rows.extend(
                    DataTransformer._extract_solutions_from_folder(
                        folder,
                        category_name,
                        None,
                        solution_id_field,
                        title_field,
                        description_field,
                        category_field,
                        folder_field,
                    )
                )

        # Create DataFrame
        df = pd.DataFrame(rows)

        if len(df) == 0:
            DataTransformer.logger.warning("No solutions found in hierarchical data")
            return df

        # Enforce data types
        df = df.astype(
            {
                "solution_id": "string",
                "title": "string",
                "description_text": "string",
                "category": "string",
                "folder": "string",
            }
        )

        # Clean and validate data
        initial_count = len(df)
        df = DataTransformer._clean_dataframe(df)
        removed = initial_count - len(df)

        if removed > 0:
            DataTransformer.logger.warning(
                f"Removed {removed} invalid solutions (missing ID or description)"
            )

        DataTransformer.logger.info(
            f"Transformed hierarchical data: {len(df)} valid solutions across {df['category'].nunique()} categories"
        )

        return df

    @staticmethod
    def _create_solution_row(
        solution: Dict[str, Any],
        category_name: str,
        folder_name: Optional[str],
        solution_id_field: str,
        title_field: str,
        description_field: str,
        category_field: str,
        folder_field: str,
    ) -> Dict[str, Any]:
        """Create a solution row from solution data.

        Args:
            solution: Solution data dictionary
            category_name: Category name
            folder_name: Folder name (can be None)
            solution_id_field: Field name for solution ID
            title_field: Field name for title
            description_field: Field name for description
            category_field: Field name for category
            folder_field: Field name for folder

        Returns:
            Dict[str, Any]: Solution row data
        """
        return {
            "solution_id": str(solution.get(solution_id_field, "")),
            "title": str(solution.get(title_field, "")),
            "description_text": str(solution.get(description_field, "")),
            "category": str(category_name),
            "folder": str(folder_name) if folder_name else None,
        }

    @staticmethod
    def _extract_solutions_from_folder(
        folder: Dict[str, Any],
        category_name: str,
        parent_folder: Optional[str],
        solution_id_field: str,
        title_field: str,
        description_field: str,
        category_field: str,
        folder_field: str,
    ) -> List[Dict[str, Any]]:
        """Recursively extract solutions from nested folders.

        Args:
            folder: Folder data dictionary
            category_name: Category name
            parent_folder: Parent folder name
            solution_id_field: Field name for solution ID
            title_field: Field name for title
            description_field: Field name for description
            category_field: Field name for category
            folder_field: Field name for folder

        Returns:
            List[Dict[str, Any]]: List of solution rows
        """
        rows = []
        folder_name = folder.get("name", "")
        current_folder = folder_name if folder_name else parent_folder

        # Handle current folder solutions
        for solution in folder.get("solutions", []):
            rows.append(
                DataTransformer._create_solution_row(
                    solution,
                    category_name,
                    current_folder,
                    solution_id_field,
                    title_field,
                    description_field,
                    category_field,
                    folder_field,
                )
            )

        # Recurse into subfolders
        for subfolder in folder.get("folders", []):
            rows.extend(
                DataTransformer._extract_solutions_from_folder(
                    subfolder,
                    category_name,
                    current_folder,
                    solution_id_field,
                    title_field,
                    description_field,
                    category_field,
                    folder_field,
                )
            )

        return rows

    @staticmethod
    def _clean_dataframe(df: pd.DataFrame) -> pd.DataFrame:
        """Clean and validate DataFrame.

        Args:
            df: Input DataFrame

        Returns:
            pd.DataFrame: Cleaned DataFrame
        """
        # Drop rows with missing solution_id or empty description
        df = df.dropna(subset=["solution_id", "description_text"])
        df = df[df["solution_id"].str.strip() != ""]
        df = df[df["description_text"].str.strip() != ""]

        return df

    @staticmethod
    def detect_data_format(data: List[Dict[str, Any]]) -> str:
        """Detect the format of input data.

        Args:
            data: Input data to analyze

        Returns:
            str: Data format ('hierarchical' or 'flat')
        """
        if not data:
            return "flat"

        # Check if data has hierarchical structure (categories with folders/solutions)
        first_item = data[0]

        # Hierarchical format indicators:
        # - Has 'name' field (category name)
        # - Has 'solutions' and/or 'folders' arrays
        if "name" in first_item and (
            "solutions" in first_item or "folders" in first_item
        ):
            return "hierarchical"

        # Flat format indicators:
        # - Has 'solution_id' or similar ID field
        # - Has 'title' or similar title field
        if "solution_id" in first_item or "title" in first_item:
            return "flat"

        return "flat"  # Default to flat format
