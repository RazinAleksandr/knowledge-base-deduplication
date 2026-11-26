"""Text vectorization module for knowledge base deduplication service.

Handles embedding generation using OpenAI API for semantic similarity search.
"""

import logging
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

import numpy as np
import openai
import tiktoken
from tqdm import tqdm

from .models import (
    PreprocessedDataset,
    PreprocessedItem,
    VectorizationCosts,
    VectorizationResult,
)


class Vectorizer:
    """Generates embeddings for knowledge base texts using OpenAI API.

    Supports multiple text levels: title, solution, and chunks.
    All methods are static - no initialization needed.
    """

    logger = logging.getLogger(__name__)

    # Model-specific cost per 1K tokens (as of 2024)
    COST_PER_1K_TOKENS = {
        "text-embedding-3-small": 0.00002,
        "text-embedding-3-large": 0.00013,
        "text-embedding-ada-002": 0.0001,
    }

    @staticmethod
    def vectorize(
        data: Union[PreprocessedDataset, Sequence[PreprocessedItem]],
        levels: List[str] = ["title", "solution", "chunks"],
        embedding_model: str = "text-embedding-3-large",
        batch_size: int = 100,
        api_key: Optional[str] = None,
        api_timeout: int = 30,
        max_retries: int = 3,
    ) -> VectorizationResult:
        """Generate embeddings for all specified text levels.

        Args:
            data: Preprocessed dataset with cleaned texts
            levels: List of text levels to vectorize
            embedding_model: OpenAI embedding model name
            batch_size: Number of texts to process in one API call
            api_key: OpenAI API key
            api_timeout: API timeout in seconds
            max_retries: Maximum retry attempts for failed API calls

        Returns:
            VectorizationResult: Embeddings, costs, and statistics
        """
        if isinstance(data, PreprocessedDataset):
            items = data.items
        else:
            items = list(data)

        if not items:
            return VectorizationResult(
                embeddings={},
                costs=VectorizationCosts(),
                statistics={
                    "embedding_model": embedding_model,
                    "levels": [],
                    "costs": {},
                },
            )

        Vectorizer.logger.info(f"Starting vectorization for levels: {levels}")
        start_time = time.time()

        # Initialize OpenAI client
        client = openai.OpenAI(api_key=api_key)

        # Initialize tokenizer for cost calculation
        try:
            tokenizer = tiktoken.encoding_for_model(embedding_model)
        except KeyError:
            # Fallback to cl100k_base encoding for newer models
            tokenizer = tiktoken.get_encoding("cl100k_base")

        # Cost tracking
        costs = {
            "total_cost": 0.0,
            "api_calls": 0,
            "tokens_used": 0,
            "vectorization_time": 0.0,
        }

        # Generate embeddings for each level
        embeddings = {}
        for level in levels:
            Vectorizer.logger.info(f"Vectorizing {level} level...")
            level_embeddings, level_costs = Vectorizer._vectorize_level(
                items=items,
                level=level,
                client=client,
                tokenizer=tokenizer,
                embedding_model=embedding_model,
                batch_size=batch_size,
                api_timeout=api_timeout,
                max_retries=max_retries,
            )
            embeddings[level] = level_embeddings

            # Update costs
            costs["api_calls"] += level_costs["api_calls"]
            costs["tokens_used"] += level_costs["tokens_used"]
            costs["total_cost"] += level_costs["total_cost"]

        costs["vectorization_time"] = time.time() - start_time
        Vectorizer.logger.info(
            f"Vectorization completed in {costs['vectorization_time']:.2f}s"
        )
        Vectorizer.logger.info(f"Total cost: ${costs['total_cost']:.4f}")

        # Get statistics
        stats = Vectorizer.get_statistics(embeddings, embedding_model, costs)

        return VectorizationResult(
            embeddings=embeddings,
            costs=VectorizationCosts(**costs),
            statistics=stats,
        )

    @staticmethod
    def _vectorize_level(
        items: Sequence[PreprocessedItem],
        level: str,
        client: openai.OpenAI,
        tokenizer: tiktoken.Encoding,
        embedding_model: str,
        batch_size: int,
        api_timeout: int,
        max_retries: int,
    ) -> Tuple[np.ndarray, Dict[str, Any]]:
        """Generate embeddings for a specific text level.

        Args:
            items: Sequence of preprocessed items
            level: Text level name (title, solution, chunks)
            client: OpenAI client instance
            tokenizer: Tiktoken tokenizer instance
            embedding_model: OpenAI embedding model name
            batch_size: Number of texts to process in one API call
            api_timeout: API timeout in seconds
            max_retries: Maximum retry attempts for failed API calls

        Returns:
            Tuple[np.ndarray, Dict[str, Any]]: Embeddings array and costs
        """
        texts = Vectorizer._extract_texts_for_level(items, level)

        if not texts:
            Vectorizer.logger.warning(f"No texts found for level: {level}")
            return np.array([]), {"api_calls": 0, "tokens_used": 0, "total_cost": 0.0}

        Vectorizer.logger.info(f"Processing {len(texts)} texts for {level} level")

        # Process in batches
        all_embeddings = []
        costs = {"api_calls": 0, "tokens_used": 0, "total_cost": 0.0}

        for i in tqdm(range(0, len(texts), batch_size), desc=f"Vectorizing {level}"):
            batch_texts = texts[i : i + batch_size]
            batch_embeddings, batch_costs = Vectorizer._get_embedding_batch(
                texts=batch_texts,
                client=client,
                tokenizer=tokenizer,
                embedding_model=embedding_model,
                api_timeout=api_timeout,
                max_retries=max_retries,
            )
            all_embeddings.extend(batch_embeddings)

            # Update costs
            costs["api_calls"] += batch_costs["api_calls"]
            costs["tokens_used"] += batch_costs["tokens_used"]
            costs["total_cost"] += batch_costs["total_cost"]

        return np.array(all_embeddings), costs

    @staticmethod
    def _extract_texts_for_level(
        items: Sequence[PreprocessedItem], level: str
    ) -> List[str]:
        """Extract texts for a specific level from the data.

        Args:
            items: Sequence of preprocessed items
            level: Text level name

        Returns:
            List[str]: List of texts to vectorize
        """
        texts = []

        if level == "title":
            texts = [item.title_cleaned for item in items]
        elif level == "solution":
            texts = [item.description_cleaned for item in items]
        elif level == "chunks":
            # Extract all chunks from all items
            for item in items:
                for chunk in item.chunks:
                    texts.append(chunk.text)
        else:
            raise ValueError(f"Unknown level: {level}")

        # Filter out empty texts
        texts = [text for text in texts if text and text.strip()]

        return texts

    @staticmethod
    def _get_embedding_batch(
        texts: List[str],
        client: openai.OpenAI,
        tokenizer: tiktoken.Encoding,
        embedding_model: str,
        api_timeout: int,
        max_retries: int,
    ) -> Tuple[List[List[float]], Dict[str, Any]]:
        """Get embeddings for a batch of texts via OpenAI API.

        Args:
            texts: List of texts to embed
            client: OpenAI client instance
            tokenizer: Tiktoken tokenizer instance
            embedding_model: OpenAI embedding model name
            api_timeout: API timeout in seconds
            max_retries: Maximum retry attempts for failed API calls

        Returns:
            Tuple[List[List[float]], Dict[str, Any]]: Embeddings and costs

        Raises:
            Exception: If API call fails after retries
        """
        # Calculate tokens for cost estimation
        total_tokens = sum(len(tokenizer.encode(text)) for text in texts)
        costs = {"api_calls": 0, "tokens_used": 0, "total_cost": 0.0}

        for attempt in range(max_retries):
            try:
                response = client.embeddings.create(
                    model=embedding_model, input=texts, timeout=api_timeout
                )

                # Extract embeddings
                embeddings = [data.embedding for data in response.data]

                # Update cost tracking
                costs["api_calls"] = 1
                costs["tokens_used"] = total_tokens
                costs["total_cost"] = Vectorizer._calculate_cost(
                    total_tokens, embedding_model
                )

                return embeddings, costs

            except Exception as e:
                Vectorizer.logger.warning(f"API call attempt {attempt + 1} failed: {e}")
                if attempt == max_retries - 1:
                    raise Exception(
                        f"Failed to get embeddings after {max_retries} attempts: {e}"
                    )

                # Exponential backoff
                time.sleep(2**attempt)

        return [], costs

    @staticmethod
    def _calculate_cost(num_tokens: int, embedding_model: str) -> float:
        """Calculate API cost based on token usage.

        Args:
            num_tokens: Number of tokens used
            embedding_model: OpenAI embedding model name

        Returns:
            float: Cost in USD
        """
        cost_per_1k = Vectorizer.COST_PER_1K_TOKENS.get(embedding_model, 0.0001)
        return (num_tokens / 1000) * cost_per_1k

    @staticmethod
    def save(
        embeddings: Dict[str, np.ndarray],
        output_path: str,
        embedding_model: str,
        costs: Union[VectorizationCosts, Dict[str, Any]],
    ) -> None:
        """Save embeddings to numpy files.

        Args:
            embeddings: Dictionary of embeddings by level
            output_path: Base path for saving embeddings
            embedding_model: OpenAI embedding model name
            costs: Cost tracking information
        """
        output_path = Path(output_path)
        output_path.mkdir(parents=True, exist_ok=True)

        for level, embedding_array in embeddings.items():
            file_path = output_path / f"{level}_embeddings.npy"
            np.save(file_path, embedding_array)
            Vectorizer.logger.info(f"Saved {level} embeddings to {file_path}")

        # Save embeddings metadata
        metadata = {
            "embedding_model": embedding_model,
            "levels": list(embeddings.keys()),
            "shapes": {level: emb.shape for level, emb in embeddings.items()},
            "costs": (
                costs.model_dump() if isinstance(costs, VectorizationCosts) else costs
            ),
            "timestamp": time.time(),
        }

        metadata_path = output_path / "embeddings_metadata.json"
        import json

        with open(metadata_path, "w") as f:
            json.dump(metadata, f, indent=2)

        Vectorizer.logger.info(f"Saved embeddings metadata to {metadata_path}")

    @staticmethod
    def load(input_path: str) -> Dict[str, np.ndarray]:
        """Load embeddings from numpy files.

        Args:
            input_path: Base path for loading embeddings

        Returns:
            Dict[str, np.ndarray]: Loaded embeddings
        """
        input_path = Path(input_path)
        embeddings = {}

        # Load metadata first
        metadata_path = input_path / "embeddings_metadata.json"
        if metadata_path.exists():
            import json

            with open(metadata_path, "r") as f:
                metadata = json.load(f)

            # Load embeddings for each level
            for level in metadata["levels"]:
                file_path = input_path / f"{level}_embeddings.npy"
                if file_path.exists():
                    embeddings[level] = np.load(file_path)
                    Vectorizer.logger.info(
                        f"Loaded {level} embeddings from {file_path}"
                    )
                else:
                    Vectorizer.logger.warning(f"Embeddings file not found: {file_path}")
        else:
            Vectorizer.logger.warning(f"Metadata file not found: {metadata_path}")

        return embeddings

    @staticmethod
    def get_statistics(
        embeddings: Dict[str, np.ndarray],
        embedding_model: str,
        costs: Union[VectorizationCosts, Dict[str, Any]],
    ) -> Dict[str, Any]:
        """Get statistics about the generated embeddings.

        Args:
            embeddings: Dictionary of embeddings by level
            embedding_model: OpenAI embedding model name
            costs: Cost tracking information

        Returns:
            Dict[str, Any]: Embedding statistics
        """
        stats = {
            "embedding_model": embedding_model,
            "levels": list(embeddings.keys()),
            "costs": (
                costs.model_dump() if isinstance(costs, VectorizationCosts) else costs
            ),
        }

        for level, emb_array in embeddings.items():
            if len(emb_array) > 0:
                stats[f"{level}_count"] = len(emb_array)
                stats[f"{level}_dimension"] = (
                    emb_array.shape[1] if len(emb_array.shape) > 1 else 0
                )
                stats[f"{level}_mean_norm"] = float(
                    np.mean(np.linalg.norm(emb_array, axis=1))
                )
                stats[f"{level}_std_norm"] = float(
                    np.std(np.linalg.norm(emb_array, axis=1))
                )

        return stats

    @staticmethod
    def validate_embeddings(embeddings: Dict[str, np.ndarray]) -> bool:
        """Validate that embeddings are properly generated.

        Args:
            embeddings: Dictionary of embeddings to validate

        Returns:
            bool: True if embeddings are valid
        """
        for level, emb_array in embeddings.items():
            if len(emb_array) == 0:
                Vectorizer.logger.warning(f"No embeddings found for level: {level}")
                return False

            # Check for NaN or infinite values
            if np.any(np.isnan(emb_array)) or np.any(np.isinf(emb_array)):
                Vectorizer.logger.error(f"Invalid values found in {level} embeddings")
                return False

            # Check embedding dimensions
            if len(emb_array.shape) != 2:
                Vectorizer.logger.error(
                    f"Invalid shape for {level} embeddings: {emb_array.shape}"
                )
                return False

            # Check that embeddings are normalized (should be close to 1.0)
            norms = np.linalg.norm(emb_array, axis=1)
            if not np.allclose(norms, 1.0, atol=0.1):
                Vectorizer.logger.warning(
                    f"Embeddings for {level} may not be properly normalized"
                )

        Vectorizer.logger.info("Embedding validation passed")
        return True

    @staticmethod
    def get_model_info(embedding_model: str) -> Dict[str, Any]:
        """Get information about the embedding model.

        Args:
            embedding_model: OpenAI embedding model name

        Returns:
            Dict[str, Any]: Model information
        """
        dimensions_map = {
            "text-embedding-3-small": 1536,
            "text-embedding-3-large": 3072,
            "text-embedding-ada-002": 1536,
        }

        return {
            "model": embedding_model,
            "cost_per_1k_tokens": Vectorizer.COST_PER_1K_TOKENS.get(
                embedding_model, 0.0001
            ),
            "max_tokens": 8191,  # OpenAI embedding limit
            "dimensions": dimensions_map.get(embedding_model, 1536),
        }
