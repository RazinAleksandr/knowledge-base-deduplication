"""Text preprocessing module for knowledge base deduplication service.

Handles text cleaning, normalization, and chunking for vectorization.
"""

import json
import logging
import re
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Union

import html2text
import pandas as pd
from bs4 import BeautifulSoup
from langchain_text_splitters import RecursiveCharacterTextSplitter

from .models import (
    KnowledgeBaseDataset,
    KnowledgeBaseItem,
    PreprocessedDataset,
    PreprocessedItem,
    TextChunk,
)


class Preprocessor:
    """Preprocesses knowledge base texts for vectorization.

    Performs HTML/Markdown cleaning, Unicode normalization, and text chunking.
    All methods are static - no initialization needed.
    """

    logger = logging.getLogger(__name__)

    # Initialize HTML to text converter as class-level constant
    _html_converter = html2text.HTML2Text()
    _html_converter.ignore_links = True
    _html_converter.ignore_images = True
    _html_converter.ignore_emphasis = True
    _html_converter.body_width = 0  # Don't wrap lines

    @staticmethod
    def preprocess(
        data: Union[KnowledgeBaseDataset, Sequence[KnowledgeBaseItem]],
        chunk_size: int = 400,
        chunk_overlap: int = 50,
        max_title_length: int = 1000,
        max_solution_length: int = 200000,
    ) -> PreprocessedDataset:
        """Preprocess all texts in the dataset.

        Args:
            data: Knowledge base dataset to preprocess
            chunk_size: Maximum size of text chunks
            chunk_overlap: Overlap between consecutive chunks
            max_title_length: Maximum allowed title length
            max_solution_length: Maximum allowed solution length

        Returns:
            PreprocessedDataset: Preprocessed data with cleaned texts and chunks
        """
        if isinstance(data, KnowledgeBaseDataset):
            items = data.items
        else:
            items = list(data)

        if not items:
            return PreprocessedDataset(items=[])

        df = pd.DataFrame(
            [item.model_dump_for_dataframe() for item in items]  # type: ignore[attr-defined]
        )

        Preprocessor.logger.info(f"Starting preprocessing of {len(df)} items")

        # Clean and normalize texts
        df["title_cleaned"] = df["title"].apply(Preprocessor.clean_text)
        df["description_cleaned"] = df["description_text"].apply(
            Preprocessor.clean_text
        )

        # Apply length limits with truncation
        df["title_cleaned"] = df["title_cleaned"].apply(
            lambda x: Preprocessor._truncate_text(x, max_title_length)
        )
        df["description_cleaned"] = df["description_cleaned"].apply(
            lambda x: Preprocessor._truncate_text(x, max_solution_length)
        )

        # Initialize text splitter
        splitter = RecursiveCharacterTextSplitter(
            chunk_size=chunk_size,
            chunk_overlap=chunk_overlap,
            length_function=len,
        )

        # Create chunks for long texts
        df["chunks"] = df.apply(
            lambda row: Preprocessor.create_chunks(
                text=row["description_cleaned"],
                text_id=row.get("solution_id", f"item_{row.name}"),
                splitter=splitter,
            ),
            axis=1,
        )

        # Filter out empty items
        initial_count = len(df)
        df = df[
            (df["title_cleaned"].str.strip() != "")
            & (df["description_cleaned"].str.strip() != "")
        ].copy()

        filtered_count = initial_count - len(df)
        if filtered_count > 0:
            Preprocessor.logger.warning(f"Filtered out {filtered_count} empty items")

        Preprocessor.logger.info(f"Preprocessing completed. {len(df)} items remaining")
        records = df.to_dict(orient="records")

        preprocessed_items: List[PreprocessedItem] = []
        for record in records:
            chunk_objs = [
                chunk if isinstance(chunk, TextChunk) else TextChunk(**chunk)
                for chunk in record.get("chunks", [])
            ]
            record["chunks"] = chunk_objs
            preprocessed_items.append(PreprocessedItem(**record))

        return PreprocessedDataset(items=preprocessed_items)

    @staticmethod
    def clean_text(text: str) -> str:
        """Clean and normalize a single text.

        Args:
            text: Raw text to clean

        Returns:
            str: Cleaned and normalized text
        """
        if not isinstance(text, str) or not text.strip():
            return ""

        # Remove HTML and Markdown
        cleaned = Preprocessor.remove_html_markdown(text)

        # Normalize Unicode
        cleaned = Preprocessor.normalize_unicode(cleaned)

        # Clean whitespace and special characters
        cleaned = Preprocessor._clean_whitespace(cleaned)

        return cleaned.strip()

    @staticmethod
    def remove_html_markdown(text: str) -> str:
        """Remove HTML tags and Markdown formatting.

        Args:
            text: Text with HTML/Markdown

        Returns:
            str: Plain text without formatting
        """
        if not text:
            return ""

        # Convert HTML to text
        try:
            text = Preprocessor._html_converter.handle(text)
        except Exception as e:
            Preprocessor.logger.warning(f"HTML conversion failed: {e}, using fallback")
            # Fallback: use BeautifulSoup for basic HTML removal
            soup = BeautifulSoup(text, "html.parser")
            text = soup.get_text()

        # Remove Markdown formatting
        text = re.sub(r"#{1,6}\s+", "", text)  # Headers
        text = re.sub(r"\*\*(.*?)\*\*", r"\1", text)  # Bold
        text = re.sub(r"\*(.*?)\*", r"\1", text)  # Italic
        text = re.sub(r"`(.*?)`", r"\1", text)  # Inline code
        text = re.sub(r"```[\s\S]*?```", "", text)  # Code blocks
        text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)  # Links
        text = re.sub(r"!\[([^\]]*)\]\([^)]+\)", "", text)  # Images

        return text

    @staticmethod
    def normalize_unicode(text: str) -> str:
        """Normalize Unicode characters to NFC form.

        Args:
            text: Text to normalize

        Returns:
            str: Unicode normalized text
        """
        if not text:
            return ""

        # Normalize to NFC (Canonical Decomposition, followed by Canonical Composition)
        text = unicodedata.normalize("NFC", text)

        # Remove or replace problematic characters
        text = re.sub(r"[\u200b-\u200d\u2060\ufeff]", "", text)  # Zero-width characters
        text = re.sub(r"[\u00a0]", " ", text)  # Non-breaking space

        return text

    @staticmethod
    def create_chunks(
        text: str, text_id: str, splitter: RecursiveCharacterTextSplitter
    ) -> List[TextChunk]:
        """Split text into overlapping chunks using RecursiveCharacterTextSplitter.

        Args:
            text: Text to chunk
            text_id: Identifier for the original text
            splitter: Configured RecursiveCharacterTextSplitter instance

        Returns:
            List[TextChunk]: List of chunk models with text and metadata
        """
        if not text or not text.strip():
            return []

        # Use RecursiveCharacterTextSplitter for proper chunking
        chunk_texts = splitter.split_text(text)

        chunks: List[TextChunk] = []
        for chunk_index, chunk_text in enumerate(chunk_texts):
            if chunk_text.strip():  # Only add non-empty chunks
                cleaned_text = chunk_text.strip()
                chunks.append(
                    TextChunk(
                        chunk_id=f"{text_id}_chunk_{chunk_index}",
                        text=cleaned_text,
                        start_pos=0,  # LangChain doesn't provide position info
                        end_pos=len(cleaned_text),
                        chunk_index=chunk_index,
                    )
                )

        return chunks

    @staticmethod
    def _clean_whitespace(text: str) -> str:
        """Clean whitespace and special characters.

        Args:
            text: Text to clean

        Returns:
            str: Cleaned text
        """
        if not text:
            return ""

        # Replace multiple whitespace with single space
        text = re.sub(r"\s+", " ", text)

        # Remove leading/trailing whitespace from lines
        text = "\n".join(line.strip() for line in text.split("\n"))

        # Remove empty lines
        text = re.sub(r"\n\s*\n", "\n", text)

        return text

    @staticmethod
    def _truncate_text(text: str, max_length: int) -> str:
        """Truncate text to maximum length with logging.

        Args:
            text: Text to truncate
            max_length: Maximum allowed length

        Returns:
            str: Truncated text
        """
        if not text or len(text) <= max_length:
            return text

        # Log truncation
        Preprocessor.logger.warning(
            f"Truncating text from {len(text)} to {max_length} characters"
        )

        # Truncate at word boundary if possible
        truncated = text[:max_length]
        last_space = truncated.rfind(" ")
        if last_space > max_length * 0.8:  # If we can keep most of the text
            truncated = truncated[:last_space]

        return truncated + "..."

    @staticmethod
    def save(
        preprocessed_data: Union[PreprocessedDataset, Sequence[PreprocessedItem]],
        output_path: str,
    ) -> None:
        """Save preprocessed data to file.

        Args:
            preprocessed_data: Processed dataset
            output_path: Path to save the data
        """
        output_path = Path(output_path)
        output_path.parent.mkdir(parents=True, exist_ok=True)

        if isinstance(preprocessed_data, PreprocessedDataset):
            records = [item.model_dump() for item in preprocessed_data.items]
        else:
            records = [item.model_dump() for item in preprocessed_data]

        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(records, f, indent=2, ensure_ascii=False)

        Preprocessor.logger.info(f"Preprocessed data saved to {output_path}")

    @staticmethod
    def get_statistics(
        data: Union[PreprocessedDataset, Sequence[PreprocessedItem]],
    ) -> Dict[str, Any]:
        """Get statistics about the created chunks.

        Args:
            data: Preprocessed dataset with chunks

        Returns:
            Dict[str, Any]: Chunk statistics
        """
        if isinstance(data, PreprocessedDataset):
            items = data.items
        else:
            items = list(data)

        total_chunks = sum(item.chunk_count for item in items)
        avg_chunks_per_item = total_chunks / len(items) if items else 0

        # Calculate chunk length statistics
        all_chunk_lengths = []
        for item in items:
            for chunk in item.chunks:
                all_chunk_lengths.append(len(chunk.text))

        stats = {
            "total_items": len(items),
            "total_chunks": total_chunks,
            "avg_chunks_per_item": round(avg_chunks_per_item, 2),
            "avg_chunk_length": (
                round(sum(all_chunk_lengths) / len(all_chunk_lengths), 2)
                if all_chunk_lengths
                else 0
            ),
            "min_chunk_length": min(all_chunk_lengths) if all_chunk_lengths else 0,
            "max_chunk_length": max(all_chunk_lengths) if all_chunk_lengths else 0,
        }

        return stats
