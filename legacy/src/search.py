"""Candidate search module for knowledge base deduplication service.

Handles similarity search and candidate filtering for duplicate detection.
"""

import json
import logging
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

import numpy as np

from .indexing import Indexer
from .models import (
    EnrichedCandidate,
    PreprocessedDataset,
    PreprocessedItem,
    SearchCandidate,
)


class Search:
    """Performs similarity search and candidate selection for duplicate detection.

    Uses ANN indexes to find potential duplicate pairs and filters by similarity threshold.
    All methods are static - no initialization needed.
    """

    logger = logging.getLogger(__name__)

    @staticmethod
    def search_single_item(
        item: Dict[str, Any],
        indexer: Any,
        embeddings: Dict[str, np.ndarray],
        levels: List[str],
        similarity_threshold: float = 0.8,
        top_k: int = 5,
        current_index: Optional[int] = None,
        chunk_to_item_mapping: Optional[Dict[int, int]] = None,
    ) -> List[SearchCandidate]:
        """Search for candidates for a single item.

        Args:
            item: Single knowledge base item
            indexer: Built ANN indexer
            embeddings: Precomputed embeddings for each level
            levels: Text levels to search
            similarity_threshold: Minimum similarity for candidate inclusion
            top_k: Number of nearest neighbors to retrieve
            current_index: Current item index (for self-match filtering)
            chunk_to_item_mapping: Mapping from chunk index to parent item index

        Returns:
            List[Dict]: Candidate pairs for this item
        """
        # Expect item to already contain embedding vectors per level under keys like
        # 'title', 'solution', 'chunks' (single vector for title/solution, list for chunks).
        candidates: List[SearchCandidate] = []

        for level in levels:
            if level not in indexer.indexes:
                continue

            # Normalize query vectors per level
            if level in item and isinstance(item[level], np.ndarray):
                level_vectors = [item[level]]
            elif level == "chunks" and isinstance(item.get(level), list):
                level_vectors = [np.array(c) for c in item[level] if c is not None]
            else:
                continue

            for qv in level_vectors:
                indices, distances = indexer.search_single_level(
                    level=level,
                    query_vector=qv,
                    top_k=top_k,
                    include_distances=True,
                )
                for idx, dist in zip(indices, distances):
                    # For chunks level, map chunk index to parent item index
                    if level == "chunks" and chunk_to_item_mapping is not None:
                        target_item_idx = chunk_to_item_mapping.get(idx)
                        if target_item_idx is None:
                            continue
                        # Skip self-matches (same parent item)
                        if (
                            current_index is not None
                            and target_item_idx == current_index
                        ):
                            continue
                        target_index = target_item_idx
                    else:
                        # For title/solution levels, use direct index
                        if current_index is not None and idx == current_index:
                            continue
                        target_index = idx

                    # Use cosine similarity between query vector and base vector
                    base_vec = embeddings[level][idx]
                    sim = Search.calculate_cosine_similarity(qv, base_vec)
                    if sim < similarity_threshold:
                        continue
                    candidates.append(
                        SearchCandidate(
                            source_id=item.get("solution_id", "new_item"),
                            source_index=item.get("source_index"),
                            target_index=target_index,
                            level=level,
                            distance=float(dist) if dist is not None else None,
                            similarity=float(sim),
                            found_in=[level],
                        )
                    )

        # Return candidates (global deduplication happens after enrichment)
        return candidates

    @staticmethod
    def aggregate_candidates(
        candidates: Sequence[SearchCandidate],
    ) -> List[SearchCandidate]:
        """Aggregate candidates across levels by pair, keeping max similarity and found_in list.

        Supports both base-vs-base (source_id/target_id) and new-vs-base (source_id/target_index).

        Args:
            candidates: Filtered per-level candidates

        Returns:
            List[Dict[str, Any]]: Aggregated candidates
        """
        merged: Dict[Tuple[Any, Any, str], SearchCandidate] = {}
        for c in candidates:
            source = c.source_id if c.source_id is not None else c.source_index
            # Prefer target_id when present; fallback to target_index
            has_target_id = c.target_id is not None
            target = c.target_id if c.target_id is not None else c.target_index
            # key_type distinguishes id vs index to avoid collisions
            key_type = "id" if has_target_id else "index"
            key = (source, target, key_type)

            if key not in merged:
                found_list: List[str] = []
                if c.level:
                    found_list = [c.level]
                merged[key] = c.model_copy(update={"found_in": found_list})
            else:
                entry = merged[key]
                sim = c.similarity
                dist = c.distance
                level = c.level or ""
                # Max similarity
                if sim > entry.similarity:
                    entry.similarity = sim
                    # Optionally keep distance from the best-similarity level
                    if dist is not None:
                        entry.distance = dist
                    entry.level = c.level
                # Accumulate found_in
                existing = entry.found_in
                if isinstance(existing, list):
                    found_in_list = existing
                elif isinstance(existing, str):
                    found_in_list = [existing]
                else:
                    found_in_list = []
                if level and level not in found_in_list:
                    found_in_list.append(level)
                entry.found_in = found_in_list

        return list(merged.values())

    @staticmethod
    def calculate_cosine_similarity(vec1: np.ndarray, vec2: np.ndarray) -> float:
        """Calculate cosine similarity between two vectors.

        Args:
            vec1: First embedding vector
            vec2: Second embedding vector

        Returns:
            float: Cosine similarity score (0-1)
        """
        if vec1.ndim != 1:
            vec1 = vec1.flatten()
        if vec2.ndim != 1:
            vec2 = vec2.flatten()
        denom = np.linalg.norm(vec1) * np.linalg.norm(vec2)
        if denom == 0:
            return 0.0
        return float(np.dot(vec1, vec2) / denom)

    @staticmethod
    def enrich_candidates(
        candidates: Sequence[SearchCandidate],
        base_data: Union[PreprocessedDataset, Sequence[PreprocessedItem]],
        new_data: Optional[
            Union[PreprocessedDataset, Sequence[PreprocessedItem]]
        ] = None,
    ) -> List[EnrichedCandidate]:
        """Enrich candidate pairs with full solution context for classification.

        Args:
            candidates: Raw candidate pairs from search
            base_data: Base knowledge base DataFrame
            new_data: New items DataFrame (for check_new workflow)

        Returns:
            List[Dict[str, Any]]: Enriched candidates ready for GPT classification
        """
        if isinstance(base_data, PreprocessedDataset):
            base_items = base_data.items
        else:
            base_items = list(base_data)

        if new_data is not None:
            if isinstance(new_data, PreprocessedDataset):
                new_items = new_data.items
            else:
                new_items = list(new_data)
        else:
            new_items = []

        base_by_id = {
            item.solution_id: item
            for item in base_items
            if item.solution_id is not None
        }
        new_by_id = {
            item.solution_id: item for item in new_items if item.solution_id is not None
        }

        enriched: List[EnrichedCandidate] = []

        for c in candidates:
            source_id = c.source_id
            target_index = c.target_index
            target_id = c.target_id

            # Get source solution (from new_data if available, otherwise base_data)
            source_item: Optional[PreprocessedItem] = None

            if new_items and source_id is not None:
                source_item = new_by_id.get(source_id)
            if source_item is None and source_id is not None:
                source_item = base_by_id.get(source_id)
            if source_item is None and new_items and c.source_index is not None:
                idx = c.source_index
                if 0 <= idx < len(new_items):
                    source_item = new_items[idx]
            if source_item is None and source_id is None and c.source_index is not None:
                idx = c.source_index
                if 0 <= idx < len(base_items):
                    source_item = base_items[idx]

            # Get target solution (always from base_data)
            target_item: Optional[PreprocessedItem] = None
            if target_id is not None:
                target_item = base_by_id.get(target_id)
            if target_item is None and target_index is not None:
                idx = int(target_index)
                if 0 <= idx < len(base_items):
                    target_item = base_items[idx]

            if source_item is None or target_item is None:
                continue

            # Normalize found_in: "chunks" → "chunk"
            found_in_raw = c.found_in
            if isinstance(found_in_raw, str):
                normalized_levels = [
                    "chunk" if found_in_raw == "chunks" else found_in_raw
                ]
            elif isinstance(found_in_raw, list):
                normalized_levels = [
                    "chunk" if lvl == "chunks" else lvl for lvl in found_in_raw if lvl
                ]
            else:
                normalized_levels = []

            if not normalized_levels:
                found_in_value: Union[str, List[str]] = "solution"
            elif len(normalized_levels) == 1:
                found_in_value = normalized_levels[0]
            else:
                found_in_value = normalized_levels

            enriched.append(
                EnrichedCandidate(
                    id1=str(source_item.solution_id or ""),
                    id2=str(target_item.solution_id or ""),
                    title1=str(source_item.title_cleaned or source_item.title),
                    title2=str(target_item.title_cleaned or target_item.title),
                    category1=str(source_item.category or ""),
                    category2=str(target_item.category or ""),
                    folder1=source_item.folder,
                    folder2=target_item.folder,
                    solution1_text=str(
                        source_item.description_cleaned or source_item.description_text
                    ),
                    solution2_text=str(
                        target_item.description_cleaned or target_item.description_text
                    ),
                    found_in=found_in_value,
                    similarity=c.similarity,
                    duplicate=None,
                    reason=None,
                    sim_level="sim_search",
                )
            )

        # Return enriched candidates (deduplication already done before enrichment)
        return enriched

    @staticmethod
    def _deduplicate_enriched_candidates(
        candidates: Sequence[EnrichedCandidate],
    ) -> List[EnrichedCandidate]:
        """Merge duplicate pairs from enriched candidates by combining found_in levels and taking max similarity.

        Args:
            candidates: List of enriched candidate pairs

        Returns:
            List[Dict[str, Any]]: Merged enriched candidates
        """
        pair_groups = {}

        for candidate in candidates:
            id1 = candidate.id1
            id2 = candidate.id2

            if not id1 or not id2:
                continue

            # Create a normalized pair key (always put smaller ID first)
            pair_key = tuple(sorted([id1, id2]))

            if pair_key not in pair_groups:
                pair_groups[pair_key] = []

            pair_groups[pair_key].append(candidate)

        # Merge candidates for each pair
        merged_candidates = []
        for pair_key, group_candidates in pair_groups.items():
            if len(group_candidates) == 1:
                # Single candidate, no merging needed
                merged_candidates.append(group_candidates[0])
            else:
                # Multiple candidates for same pair, merge them
                merged = Search._merge_candidate_group(group_candidates)
                merged_candidates.append(merged)

        return merged_candidates

    @staticmethod
    def _merge_candidate_group(
        candidates: Sequence[EnrichedCandidate],
    ) -> EnrichedCandidate:
        """Merge a group of candidates representing the same pair found on different levels.

        Args:
            candidates: List of candidates for the same pair

        Returns:
            Dict[str, Any]: Merged candidate with combined found_in and max similarity
        """
        if not candidates:
            return {}

        # Use the first candidate as base
        merged = candidates[0].model_copy()

        # Collect all found_in levels
        found_in_levels = set()
        max_similarity = merged.similarity

        for candidate in candidates:
            # Collect found_in levels
            found_in = candidate.found_in
            if isinstance(found_in, list):
                found_in_levels.update(found_in)
            else:
                found_in_levels.add(found_in)

            # Track maximum similarity
            max_similarity = max(max_similarity, candidate.similarity)

        # Update merged candidate
        merged.found_in = sorted(list(found_in_levels))
        merged.similarity = max_similarity

        return merged

    @staticmethod
    def get_statistics(
        candidates: Sequence[Union[SearchCandidate, EnrichedCandidate]],
    ) -> Dict[str, Any]:
        """Get statistics for search results.

        Args:
            candidates: List of candidate pairs

        Returns:
            Dict[str, Any]: Search statistics
        """
        if not candidates:
            return {
                "total_candidates": 0,
                "avg_similarity": 0.0,
                "max_similarity": 0.0,
                "min_similarity": 0.0,
                "levels_found": [],
            }

        def _get_similarity(candidate):
            if isinstance(candidate, (SearchCandidate, EnrichedCandidate)):
                return candidate.similarity
            return candidate.get("similarity", 0.0)

        similarities = [_get_similarity(c) for c in candidates]
        levels_found = set()
        for c in candidates:
            found_in = c.found_in if hasattr(c, "found_in") else c.get("found_in", [])
            if isinstance(found_in, list):
                levels_found.update(found_in)
            elif isinstance(found_in, str):
                levels_found.add(found_in)

        return {
            "total_candidates": len(candidates),
            "avg_similarity": sum(similarities) / len(similarities),
            "max_similarity": max(similarities),
            "min_similarity": min(similarities),
            "levels_found": list(levels_found),
        }

    @staticmethod
    def save(
        candidates: Sequence[Union[EnrichedCandidate, Dict[str, Any]]],
        output_path: str,
    ) -> None:
        """Save search results to file.

        Args:
            candidates: List of candidate pairs
            output_path: Path to save results
        """
        Path(output_path).parent.mkdir(parents=True, exist_ok=True)
        serializable = [
            candidate.model_dump() if hasattr(candidate, "model_dump") else candidate
            for candidate in candidates
        ]

        with open(output_path, "w") as f:
            json.dump(serializable, f, indent=2)
