"""ANN indexing module for knowledge base deduplication service.

Handles building and managing Approximate Nearest Neighbor (ANN) indexes
using Annoy for efficient similarity search.
"""

import json
import logging
import pickle
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np
from annoy import AnnoyIndex

from .models import IndexBuildResult, ItemMapping


class Indexer:
    """Builds and manages ANN indexes for efficient similarity search.

    Uses Annoy library to create approximate nearest neighbor indexes
    for different embedding levels (title, solution, chunks).
    All methods are static - no initialization needed.
    """

    logger = logging.getLogger(__name__)

    @staticmethod
    def build(
        embeddings: Dict[str, np.ndarray],
        preprocessed_data: Optional[Any] = None,
        metric: str = "angular",
        n_trees: int = 100,
        index_dir: Optional[str] = None,
    ) -> IndexBuildResult:
        """Build ANN indexes for all embedding levels.

        Args:
            embeddings: Dictionary of embeddings by level (title, solution, chunks)
            preprocessed_data: Preprocessed data to create enhanced mappings
            metric: Distance metric for Annoy ("angular", "euclidean", "manhattan", "hamming", "dot")
            n_trees: Number of trees for Annoy index (higher = more accurate, slower build)
            index_dir: Directory to save indexes

        Returns:
            IndexBuildResult: Dictionary containing indexes, mappings, metadata, and statistics
        """
        # Validate inputs
        Indexer._validate_inputs(embeddings, metric, n_trees)

        # Initialize storage
        indexes = {}
        id_mappings = {}
        index_metadata = {}

        # Create enhanced mappings if preprocessed data is available
        if preprocessed_data is not None:
            id_mappings = Indexer._create_enhanced_mappings(
                preprocessed_data, embeddings
            )
        else:
            # Create default mappings
            id_mappings = {}

        Indexer.logger.info("Starting ANN index building")
        start_time = time.time()

        # Build indexes for each level
        for level, level_embeddings in embeddings.items():
            if len(level_embeddings) == 0:
                Indexer.logger.warning(f"Skipping {level} - no embeddings")
                continue

            Indexer.logger.info(
                f"Building index for {level} level ({len(level_embeddings)} vectors)"
            )

            # Build single index
            index, mapping, metadata = Indexer._build_single_index(
                level=level,
                embeddings=level_embeddings,
                metric=metric,
                n_trees=n_trees,
                index_dir=index_dir,
            )

            # Use enhanced mapping if available, otherwise use default
            if level in id_mappings:
                mapping = id_mappings[level]

            indexes[level] = index
            id_mappings[level] = mapping
            index_metadata[level] = metadata

        build_time = time.time() - start_time
        Indexer.logger.info(f"Index building completed in {build_time:.2f}s")

        # Get statistics
        stats = Indexer.get_statistics(index_metadata)

        return IndexBuildResult(
            indexes=indexes,
            id_mappings=id_mappings,
            metadata=index_metadata,
            statistics=stats,
        )

    @staticmethod
    def _validate_inputs(
        embeddings: Dict[str, np.ndarray], metric: str, n_trees: int
    ) -> None:
        """Validate input parameters and embeddings.

        Args:
            embeddings: Dictionary of embeddings by level
            metric: Distance metric for Annoy
            n_trees: Number of trees for Annoy index
        """
        if not embeddings:
            raise ValueError("No embeddings provided")

        # Check embedding dimensions consistency
        dimensions = None
        for level, emb_array in embeddings.items():
            if len(emb_array) == 0:
                Indexer.logger.warning(f"No embeddings found for level: {level}")
                continue

            if len(emb_array.shape) != 2:
                raise ValueError(f"Embeddings for {level} must be 2D array")

            if dimensions is None:
                dimensions = emb_array.shape[1]
            elif emb_array.shape[1] != dimensions:
                raise ValueError(
                    f"Inconsistent embedding dimensions: {level} has {emb_array.shape[1]}, expected {dimensions}"
                )

        # Validate metric
        valid_metrics = ["angular", "euclidean", "manhattan", "hamming", "dot"]
        if metric not in valid_metrics:
            raise ValueError(
                f"Invalid metric: {metric}. Must be one of {valid_metrics}"
            )

        # Validate n_trees
        if n_trees < 1:
            raise ValueError("n_trees must be >= 1")

        Indexer.logger.info(
            f"Validated inputs: {len(embeddings)} embedding levels, {dimensions} dimensions"
        )
        Indexer.logger.info(f"Metric: {metric}, n_trees: {n_trees}")

    @staticmethod
    def _create_enhanced_mappings(
        preprocessed_data: Any, embeddings: Dict[str, np.ndarray]
    ) -> Dict[str, Dict[str, ItemMapping]]:
        """Create enhanced mappings with real IDs and metadata.

        Args:
            preprocessed_data: Preprocessed dataset
            embeddings: Embeddings by level

        Returns:
            Dict[str, Dict[str, ItemMapping]]: Enhanced mappings by level
        """
        mappings = {}

        # Get items from preprocessed data
        if hasattr(preprocessed_data, "items"):
            items = preprocessed_data.items
        else:
            items = preprocessed_data

        # Create mappings for each level
        for level, level_embeddings in embeddings.items():
            level_mappings = {}

            for i, item in enumerate(items):
                if i >= len(level_embeddings):
                    continue

                # Get real solution ID
                solution_id = getattr(item, "solution_id", None) or f"item_{i}"

                # Create metadata
                metadata = {
                    "folder": getattr(item, "folder", None),
                    "category": getattr(item, "category", None),
                    "title": getattr(item, "title", ""),
                }

                # Create mapping entry
                level_mappings[solution_id] = ItemMapping(
                    embedding_idx=i, metadata=metadata
                )

            mappings[level] = level_mappings

        Indexer.logger.info(f"Created enhanced mappings for {len(mappings)} levels")
        return mappings

    @staticmethod
    def _build_single_index(
        level: str,
        embeddings: np.ndarray,
        metric: str,
        n_trees: int,
        index_dir: Optional[Path],
    ) -> Tuple[AnnoyIndex, Dict[str, ItemMapping], Dict[str, Any]]:
        """Build a single Annoy index for a specific level.

        Args:
            level: Embedding level name
            embeddings: Embedding vectors
            metric: Distance metric for Annoy
            n_trees: Number of trees for Annoy index
            index_dir: Directory to save indexes

        Returns:
            Tuple[AnnoyIndex, List[int], Dict[str, Any]]: Index, ID mapping, and metadata
        """
        n_vectors, dimensions = embeddings.shape

        # Create Annoy index
        index = AnnoyIndex(dimensions, metric)

        # Add vectors to index
        for i, embedding in enumerate(embeddings):
            index.add_item(i, embedding.astype(np.float32))

        # Build index
        Indexer.logger.info(f"Building {level} index with {n_trees} trees...")
        index.build(n_trees)

        # Create ID mapping (default format)
        id_mapping = {
            f"item_{i}": ItemMapping(embedding_idx=i, metadata={})
            for i in range(n_vectors)
        }

        # Store metadata
        metadata = {
            "level": level,
            "n_vectors": n_vectors,
            "dimensions": dimensions,
            "metric": metric,
            "n_trees": n_trees,
            "build_time": time.time(),
            "index_type": "annoy",
        }

        Indexer.logger.info(
            f"Built {level} index: {n_vectors} vectors, {dimensions} dimensions"
        )

        return index, id_mapping, metadata

    @staticmethod
    def save(result: IndexBuildResult, output_path: str) -> None:
        """Save built indexes to disk.

        Args:
            indexes: Dictionary of built indexes by level
            id_mappings: Dictionary of ID mappings by level
            metadata: Index metadata by level
            output_path: Directory to save indexes
        """
        output_path = Path(output_path)
        output_path.mkdir(parents=True, exist_ok=True)

        Indexer.logger.info(f"Saving indexes to {output_path}")

        for level, index in result.indexes.items():
            # Save Annoy index
            index_file = output_path / f"{level}_index.ann"
            index.save(str(index_file))

            # Save ID mapping
            mapping_file = output_path / f"{level}_mapping.pkl"
            with open(mapping_file, "wb") as f:
                # Convert ItemMapping objects to dict for pickle compatibility
                mapping_dict = {
                    solution_id: {
                        "embedding_idx": item_mapping.embedding_idx,
                        "metadata": item_mapping.metadata,
                    }
                    for solution_id, item_mapping in result.id_mappings[level].items()
                }
                pickle.dump(mapping_dict, f)

            Indexer.logger.info(f"Saved {level} index to {index_file}")

        # Save metadata
        metadata_file = output_path / "index_metadata.json"
        with open(metadata_file, "w") as f:
            json.dump(result.metadata, f, indent=2, default=str)

        Indexer.logger.info(f"Saved index metadata to {metadata_file}")

    @staticmethod
    def load(input_path: str) -> IndexBuildResult:
        """Load indexes from disk.

        Args:
            input_path: Directory containing saved indexes

        Returns:
            Dict[str, Any]: Dictionary containing loaded indexes, mappings, and metadata
        """
        input_path = Path(input_path)

        if not input_path.exists():
            raise FileNotFoundError(f"Index directory not found: {input_path}")

        Indexer.logger.info(f"Loading indexes from {input_path}")

        # Load metadata first
        metadata_file = input_path / "index_metadata.json"
        if not metadata_file.exists():
            raise FileNotFoundError(f"Metadata file not found: {metadata_file}")

        with open(metadata_file, "r") as f:
            metadata = json.load(f)

        # Load indexes and mappings
        indexes = {}
        id_mappings = {}

        for level in metadata.keys():
            index_file = input_path / f"{level}_index.ann"
            mapping_file = input_path / f"{level}_mapping.pkl"

            if not index_file.exists():
                Indexer.logger.warning(f"Index file not found: {index_file}")
                continue

            # Load Annoy index
            level_metadata = metadata[level]
            dimensions = level_metadata["dimensions"]
            metric = level_metadata["metric"]

            index = AnnoyIndex(dimensions, metric)
            index.load(str(index_file))
            indexes[level] = index

            # Load ID mapping
            if mapping_file.exists():
                with open(mapping_file, "rb") as f:
                    mapping_data = pickle.load(f)
                    # Convert dict back to ItemMapping objects
                    id_mappings[level] = {
                        solution_id: ItemMapping(
                            embedding_idx=data["embedding_idx"],
                            metadata=data["metadata"],
                        )
                        for solution_id, data in mapping_data.items()
                    }
            else:
                # Create default mapping if not found
                n_vectors = level_metadata["n_vectors"]
                id_mappings[level] = {
                    f"item_{i}": ItemMapping(embedding_idx=i, metadata={})
                    for i in range(n_vectors)
                }

            Indexer.logger.info(
                f"Loaded {level} index: {len(id_mappings[level])} vectors"
            )

        statistics = Indexer.get_statistics(metadata)

        return IndexBuildResult(
            indexes=indexes,
            id_mappings=id_mappings,
            metadata=metadata,
            statistics=statistics,
        )

    @staticmethod
    def search(
        index: AnnoyIndex,
        query_vector: np.ndarray,
        top_k: int = 5,
        include_distances: bool = False,
    ) -> Union[List[int], Tuple[List[int], List[float]]]:
        """Search for nearest neighbors using a specific index.

        Args:
            index: Built Annoy index
            query_vector: Query vector
            top_k: Number of nearest neighbors to return
            include_distances: Whether to return distances

        Returns:
            Union[List[int], Tuple[List[int], List[float]]]: Indices (and optionally distances)
        """
        # Ensure query vector is the right shape and type
        if len(query_vector.shape) != 1:
            raise ValueError("Query vector must be 1D")

        query_vector = query_vector.astype(np.float32)

        # Search
        if include_distances:
            indices, distances = index.get_nns_by_vector(
                query_vector, top_k, include_distances=True
            )
            return indices, distances
        else:
            indices = index.get_nns_by_vector(query_vector, top_k)
            return indices

    @staticmethod
    def get_statistics(metadata: Dict[str, Any]) -> Dict[str, Any]:
        """Get statistics about built indexes.

        Args:
            metadata: Index metadata by level

        Returns:
            Dict[str, Any]: Index statistics
        """
        stats = {
            "total_indexes": len(metadata),
            "levels": list(metadata.keys()),
            "metric": metadata[next(iter(metadata))]["metric"] if metadata else None,
            "n_trees": metadata[next(iter(metadata))]["n_trees"] if metadata else None,
        }

        for level, level_metadata in metadata.items():
            stats[f"{level}_vectors"] = level_metadata.get("n_vectors", 0)
            stats[f"{level}_dimensions"] = level_metadata.get("dimensions", 0)
            stats[f"{level}_build_time"] = level_metadata.get("build_time", 0)

        return stats

    @staticmethod
    def validate(result: IndexBuildResult) -> bool:
        """Validate that indexes are properly built.

        Args:
            indexes: Dictionary of built indexes by level
            id_mappings: Dictionary of ID mappings by level
            metadata: Index metadata by level

        Returns:
            bool: True if all indexes are valid
        """
        indexes = result.indexes
        id_mappings = result.id_mappings
        metadata = result.metadata

        if not indexes:
            Indexer.logger.error("No indexes found")
            return False

        for level, index in indexes.items():
            try:
                # Test with a random vector
                n_vectors = len(id_mappings.get(level, []))
                if n_vectors == 0:
                    Indexer.logger.warning(f"No vectors in {level} index")
                    continue

                # Create a test vector with correct dimensions
                dimensions = metadata[level]["dimensions"]
                test_vector = np.random.random(dimensions).astype(np.float32)

                # Try to search
                indices = index.get_nns_by_vector(test_vector, min(5, n_vectors))

                if len(indices) == 0:
                    Indexer.logger.error(f"Index {level} returned no results")
                    return False

                Indexer.logger.info(f"Index {level} validation passed")

            except Exception as e:
                Indexer.logger.error(f"Index {level} validation failed: {e}")
                return False

        Indexer.logger.info("All indexes validated successfully")
        return True
