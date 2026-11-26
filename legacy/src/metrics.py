"""Metrics and reporting module for knowledge base deduplication service.

Handles calculation of performance metrics and generation of structured reports.
"""

import datetime
import json
import logging
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Union

import pandas as pd
import psutil

from .models import EnrichedCandidate, PreprocessedDataset, PreprocessedItem


class Metrics:
    """Calculates and reports metrics for the deduplication pipeline.

    Tracks performance, costs, and quality metrics throughout the process.
    """

    def __init__(self):
        """Initialize Metrics tracker."""
        self.start_time = time.time()
        self.logger = logging.getLogger(__name__)
        self.metrics = {
            "duplicates_sim_found": 0,
            "duplicates_gpt_found": 0,
            "sim_processing_time": 0.0,
            "gpt_processing_time": 0.0,
            "total_processing_cost": 0.0,
            "total_vectorization_cost": 0.0,
            "memory_usage": 0.0,
        }
        self.stage_times = {}
        self.costs = {"vectorization": 0.0, "classification": 0.0}

    def start_stage(self, stage_name: str) -> None:
        """Start timing a processing stage.

        Args:
            stage_name: Name of the processing stage
        """
        # Store start time for this stage
        if not hasattr(self, "_stage_start_times"):
            self._stage_start_times = {}
        self._stage_start_times[stage_name] = time.time()

    def end_stage(self, stage_name: str) -> None:
        """End timing a processing stage.

        Args:
            stage_name: Name of the processing stage
        """
        if (
            hasattr(self, "_stage_start_times")
            and stage_name in self._stage_start_times
        ):
            elapsed = time.time() - self._stage_start_times[stage_name]
            # Store elapsed time in seconds
            self.stage_times[stage_name] = elapsed
            self.logger.info(f"{stage_name} completed in {elapsed:.2f}s")

    def update_duplicate_counts(self, sim_found: int, gpt_found: int) -> None:
        """Update duplicate detection counts.

        Args:
            sim_found: Number of pairs found by similarity search
            gpt_found: Number of pairs confirmed by GPT classification
        """
        self.metrics["duplicates_sim_found"] = sim_found
        self.metrics["duplicates_gpt_found"] = gpt_found

    def update_costs(
        self, vectorization_cost: float = None, classification_cost: float = None
    ) -> None:
        """Update cost information.

        Args:
            vectorization_cost: Cost of embedding generation (None to keep existing)
            classification_cost: Cost of GPT classification (None to keep existing)
        """
        if vectorization_cost is not None:
            self.costs["vectorization"] = vectorization_cost
            self.metrics["total_vectorization_cost"] = vectorization_cost

        if classification_cost is not None:
            self.costs["classification"] = classification_cost

        # Update total cost
        self.metrics["total_processing_cost"] = (
            self.costs["vectorization"] + self.costs["classification"]
        )

    def calculate_memory_usage(self) -> float:
        """Calculate current memory usage.

        Returns:
            float: Memory usage in MB
        """
        process = psutil.Process()
        memory_mb = process.memory_info().rss / 1024 / 1024
        self.metrics["memory_usage"] = memory_mb
        return memory_mb

    def compute_metrics(self) -> Dict[str, Any]:
        """Compute final metrics from collected data.

        Returns:
            Dict[str, Any]: Complete metrics dictionary
        """
        # Calculate total processing time (sum of all stage times in seconds)
        total_time = sum(self.stage_times.values()) if self.stage_times else 0

        # Calculate memory usage
        memory_usage = self.calculate_memory_usage()

        # Calculate efficiency metrics
        efficiency = {
            "duplicates_per_second": (
                self.metrics["duplicates_sim_found"] / total_time
                if total_time > 0
                else 0
            ),
            "cost_per_duplicate": (
                self.metrics["total_processing_cost"]
                / self.metrics["duplicates_sim_found"]
                if self.metrics["duplicates_sim_found"] > 0
                else 0
            ),
        }

        current_time = time.time()
        human_timestamp = datetime.datetime.fromtimestamp(current_time).strftime(
            "%Y-%m-%d %H:%M:%S UTC"
        )

        return {
            "processing_time_seconds": round(total_time, 3),
            "stage_times_seconds": {
                k: round(v, 3) for k, v in self.stage_times.items()
            },
            "duplicates_found": {
                "similarity_search": self.metrics["duplicates_sim_found"],
                "gpt_classification": self.metrics["duplicates_gpt_found"],
            },
            "costs_dollars": {
                "vectorization": round(self.costs["vectorization"], 6),
                "classification": round(self.costs["classification"], 6),
                "total": round(self.metrics["total_processing_cost"], 6),
            },
            "performance": {
                "memory_usage_mb": round(memory_usage, 2),
                "efficiency": {
                    "duplicates_per_second": round(
                        efficiency["duplicates_per_second"], 6
                    ),
                    "cost_per_duplicate_dollars": round(
                        efficiency["cost_per_duplicate"], 6
                    ),
                },
            },
            "timestamp_unix": current_time,
            "timestamp_human": human_timestamp,
        }

    def generate_final_report(
        self,
        classified_pairs: Sequence[Union[EnrichedCandidate, Dict[str, Any]]],
        output_path: str,
    ) -> None:
        """Generate final report in required format.

        Args:
            classified_pairs: List of classified duplicate pairs
            output_path: Path to save the report
        """
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        # Count duplicates by classification
        duplicates_confirmed = 0
        for pair in classified_pairs:
            if hasattr(pair, "duplicate"):
                duplicates_confirmed += 1 if pair.duplicate == 1 else 0
            elif isinstance(pair, dict) and pair.get("duplicate") == 1:
                duplicates_confirmed += 1

        # Generate report
        report = {
            "summary": {
                "total_candidates": len(classified_pairs),
                "duplicates_confirmed": duplicates_confirmed,
                "duplicate_rate": (
                    duplicates_confirmed / len(classified_pairs)
                    if classified_pairs
                    else 0
                ),
            },
            "metrics": self.compute_metrics(),
        }

        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(report, f, indent=2, ensure_ascii=False)

        self.logger.info(f"Final report saved to {output_path}")

    def save_metrics(self, output_path: str) -> None:
        """Save metrics to JSON file.

        Args:
            output_path: Path to save metrics.json
        """
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        metrics_data = self.compute_metrics()

        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(metrics_data, f, indent=2, ensure_ascii=False)

        self.logger.info(f"Metrics saved to {output_path}")

    def save_solutions(
        self,
        data: Union[pd.DataFrame, PreprocessedDataset, Sequence[PreprocessedItem]],
        output_path: str,
    ) -> None:
        """Save cleaned solutions to JSON file.

        Args:
            data: Processed solutions dataset
            output_path: Path to save solutions.json
        """
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        if isinstance(data, pd.DataFrame):
            records = data.to_dict("records")
        elif isinstance(data, PreprocessedDataset):
            records = [item.model_dump() for item in data.items]
        elif isinstance(data, Sequence):
            seq_items = list(data)
            if seq_items and isinstance(seq_items[0], PreprocessedItem):
                records = [item.model_dump() for item in seq_items]
            else:
                raise TypeError(
                    "Unsupported sequence type for save_solutions; expected PreprocessedItem objects."
                )
        else:
            raise TypeError(
                "Unsupported data type for save_solutions; expected DataFrame or PreprocessedDataset."
            )

        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(records, f, indent=2, ensure_ascii=False)

        self.logger.info(f"Solutions data saved to {output_path}")

    def get_processing_summary(self) -> Dict[str, Any]:
        """Get summary of processing results.

        Returns:
            Dict[str, Any]: Processing summary
        """
        total_time = sum(self.stage_times.values()) if self.stage_times else 0

        return {
            "total_time": total_time,
            "stage_times": self.stage_times.copy(),
            "duplicates_sim_found": self.metrics["duplicates_sim_found"],
            "duplicates_gpt_found": self.metrics["duplicates_gpt_found"],
            "total_processing_cost": self.metrics["total_processing_cost"],
            "memory_usage": self.metrics["memory_usage"],
        }
