"""Pydantic data models used across the knowledge base deduplication service."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator


class PipelineSettings(BaseModel):
    log_level: str = "INFO"
    output_dir: str = "./data"
    log_level_options: List[str] = Field(
        default_factory=lambda: ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
    )

    model_config = ConfigDict(extra="allow", validate_assignment=True)

    @model_validator(mode="after")
    def validate_log_level(self) -> "PipelineSettings":
        if self.log_level not in self.log_level_options:
            raise ValueError(
                f"log_level '{self.log_level}' must be one of {self.log_level_options}"
            )
        return self


class PreprocessingSettings(BaseModel):
    chunk_size: int = 400
    chunk_overlap: int = 50
    max_title_length: int = 1000
    max_solution_length: int = 200000
    remove_html: bool = True
    normalize_unicode: bool = True

    model_config = ConfigDict(extra="allow", validate_assignment=True)


class VectorizationSettings(BaseModel):
    embedding_model: str = "text-embedding-3-large"
    batch_size: int = 100
    api_timeout: int = 30
    max_retries: int = 3
    levels: List[str] = Field(default_factory=lambda: ["title", "solution", "chunks"])
    embedding_model_options: List[str] = Field(
        default_factory=lambda: [
            "text-embedding-3-small",
            "text-embedding-3-large",
            "text-embedding-ada-002",
        ]
    )
    level_options: List[str] = Field(
        default_factory=lambda: ["title", "solution", "chunks"]
    )

    model_config = ConfigDict(extra="allow", validate_assignment=True)

    @model_validator(mode="after")
    def validate_choices(self) -> "VectorizationSettings":
        if self.embedding_model not in self.embedding_model_options:
            raise ValueError(
                f"embedding_model '{self.embedding_model}' must be one of {self.embedding_model_options}"
            )
        invalid_levels = [lvl for lvl in self.levels if lvl not in self.level_options]
        if invalid_levels:
            raise ValueError(
                f"vectorization levels {invalid_levels} must be within {self.level_options}"
            )
        return self


class IndexingSettings(BaseModel):
    metric: str = "angular"
    n_trees: int = 100
    metric_options: List[str] = Field(
        default_factory=lambda: ["angular", "euclidean", "manhattan", "hamming", "dot"]
    )

    model_config = ConfigDict(extra="allow", validate_assignment=True)

    @model_validator(mode="after")
    def validate_metric(self) -> "IndexingSettings":
        if self.metric not in self.metric_options:
            raise ValueError(
                f"index metric '{self.metric}' must be one of {self.metric_options}"
            )
        return self


class SearchSettings(BaseModel):
    default_similarity_threshold: float = 0.8
    default_top_k: int = 5
    default_levels: List[str] = Field(default_factory=lambda: ["solution"])
    level_options: List[str] = Field(
        default_factory=lambda: ["title", "solution", "chunks"]
    )

    model_config = ConfigDict(extra="allow", validate_assignment=True)

    @model_validator(mode="after")
    def validate_levels(self) -> "SearchSettings":
        invalid_levels = [
            lvl for lvl in self.default_levels if lvl not in self.level_options
        ]
        if invalid_levels:
            raise ValueError(
                f"search default_levels {invalid_levels} must be within {self.level_options}"
            )
        return self


class ClassificationSettings(BaseModel):
    model: str = "gpt-4o-mini"
    batch_size: int = 10
    max_retries: int = 3
    temperature: float = 0.0
    max_tokens: int = 1000
    enabled: bool = False
    model_options: List[str] = Field(
        default_factory=lambda: ["gpt-4o-mini", "gpt-4o", "gpt-5"]
    )

    model_config = ConfigDict(extra="allow", validate_assignment=True)

    @model_validator(mode="after")
    def validate_model(self) -> "ClassificationSettings":
        if self.model not in self.model_options:
            raise ValueError(
                f"classification model '{self.model}' must be one of {self.model_options}"
            )
        return self


class APISettings(BaseModel):
    openai_api_key: Optional[str] = None

    model_config = ConfigDict(extra="allow", validate_assignment=True)


class LoadBaseCommandSettings(BaseModel):
    data_path: Optional[str] = None
    embedding_model: Optional[str] = None
    batch_size: Optional[int] = None
    levels: Optional[List[str]] = None
    chunk_size: Optional[int] = None
    index_metric: Optional[str] = None
    n_trees: Optional[int] = None
    raw_input: Optional[bool] = None

    model_config = ConfigDict(extra="allow", validate_assignment=True)


class ScanBaseCommandSettings(BaseModel):
    threshold: Optional[float] = None
    top_k: Optional[int] = None
    levels: Optional[List[str]] = None
    overwrite: Optional[bool] = None

    model_config = ConfigDict(extra="allow", validate_assignment=True)


class CheckNewCommandSettings(BaseModel):
    input: Optional[str] = None
    threshold: Optional[float] = None
    top_k: Optional[int] = None
    levels: Optional[List[str]] = None
    overwrite: Optional[bool] = None

    model_config = ConfigDict(extra="allow", validate_assignment=True)


class CommandsSettings(BaseModel):
    load_base: LoadBaseCommandSettings = Field(default_factory=LoadBaseCommandSettings)
    scan_base: ScanBaseCommandSettings = Field(default_factory=ScanBaseCommandSettings)
    check_new: CheckNewCommandSettings = Field(default_factory=CheckNewCommandSettings)

    model_config = ConfigDict(extra="allow", validate_assignment=True)


class PipelineConfigModel(BaseModel):
    pipeline: PipelineSettings = Field(default_factory=PipelineSettings)
    preprocessing: PreprocessingSettings = Field(default_factory=PreprocessingSettings)
    vectorization: VectorizationSettings = Field(default_factory=VectorizationSettings)
    indexing: IndexingSettings = Field(default_factory=IndexingSettings)
    search: SearchSettings = Field(default_factory=SearchSettings)
    classification: ClassificationSettings = Field(
        default_factory=ClassificationSettings
    )
    api: APISettings = Field(default_factory=APISettings)
    commands: CommandsSettings = Field(default_factory=CommandsSettings)

    model_config = ConfigDict(extra="allow", validate_assignment=True)

    @model_validator(mode="after")
    def validate_command_overrides(self) -> "PipelineConfigModel":
        load_cfg = self.commands.load_base
        vector_opts = self.vectorization.embedding_model_options
        level_opts = self.vectorization.level_options
        index_opts = self.indexing.metric_options

        if load_cfg.embedding_model and load_cfg.embedding_model not in vector_opts:
            raise ValueError(
                f"load_base.embedding_model '{load_cfg.embedding_model}' must be one of {vector_opts}"
            )
        if load_cfg.levels:
            invalid = [lvl for lvl in load_cfg.levels if lvl not in level_opts]
            if invalid:
                raise ValueError(
                    f"load_base.levels {invalid} must be within {level_opts}"
                )
        if load_cfg.index_metric and load_cfg.index_metric not in index_opts:
            raise ValueError(
                f"load_base.index_metric '{load_cfg.index_metric}' must be one of {index_opts}"
            )

        scan_cfg = self.commands.scan_base
        allowed_search_levels = self.search.level_options
        if scan_cfg.levels:
            invalid = [
                lvl for lvl in scan_cfg.levels if lvl not in allowed_search_levels
            ]
            if invalid:
                raise ValueError(
                    f"scan_base.levels {invalid} must be within {allowed_search_levels}"
                )

        check_cfg = self.commands.check_new
        if check_cfg.levels:
            invalid = [
                lvl for lvl in check_cfg.levels if lvl not in allowed_search_levels
            ]
            if invalid:
                raise ValueError(
                    f"check_new.levels {invalid} must be within {allowed_search_levels}"
                )

        return self


class KnowledgeBaseItem(BaseModel):
    """Represents a single raw knowledge base entry."""

    solution_id: Optional[str] = Field(default=None, description="Unique solution ID")
    title: str = Field(description="Original article title")
    description_text: str = Field(description="Original article body text")
    category: str = Field(description="Category name")
    folder: Optional[str] = Field(default=None, description="Optional folder name")

    model_config = ConfigDict(extra="allow", populate_by_name=True)

    def model_dump_for_dataframe(self) -> Dict[str, Any]:
        """Dump model preserving extra fields for DataFrame construction."""
        return self.model_dump()


class TextChunk(BaseModel):
    """Represents a single preprocessed text chunk."""

    chunk_id: str
    text: str
    start_pos: int = 0
    end_pos: int = 0
    chunk_index: int = 0

    model_config = ConfigDict(extra="ignore")


class PreprocessedItem(KnowledgeBaseItem):
    """Knowledge base item after text cleaning and chunking."""

    title_cleaned: str
    description_cleaned: str
    chunks: List[TextChunk] = Field(default_factory=list)

    model_config = ConfigDict(extra="allow")

    @property
    def chunk_count(self) -> int:
        return len(self.chunks)


class KnowledgeBaseDataset(BaseModel):
    """Collection of raw knowledge base entries."""

    items: List[KnowledgeBaseItem]

    model_config = ConfigDict(arbitrary_types_allowed=True)

    def __len__(self) -> int:
        return len(self.items)

    def __iter__(self):
        return iter(self.items)

    def to_dataframe(self):
        import pandas as pd  # Local import to avoid hard dependency at import time

        return pd.DataFrame([item.model_dump_for_dataframe() for item in self.items])


class PreprocessedDataset(BaseModel):
    """Collection of preprocessed knowledge base entries."""

    items: List[PreprocessedItem]

    model_config = ConfigDict(arbitrary_types_allowed=True)

    def __len__(self) -> int:
        return len(self.items)

    def __iter__(self):
        return iter(self.items)

    def to_dataframe(self):
        import pandas as pd

        return pd.DataFrame([item.model_dump() for item in self.items])


class VectorizationCosts(BaseModel):
    total_cost: float = 0.0
    api_calls: int = 0
    tokens_used: int = 0
    vectorization_time: float = 0.0


class VectorizationResult(BaseModel):
    embeddings: Dict[str, np.ndarray]
    costs: VectorizationCosts
    statistics: Dict[str, Any]

    model_config = ConfigDict(arbitrary_types_allowed=True)


class ItemMapping(BaseModel):
    """Mapping entry for a single item with its embedding index and metadata."""

    embedding_idx: int
    metadata: Dict[str, Any]


class IndexBuildResult(BaseModel):
    indexes: Dict[str, Any]
    id_mappings: Dict[str, Dict[str, ItemMapping]]  # Changed to new format
    metadata: Dict[str, Any]
    statistics: Dict[str, Any]

    model_config = ConfigDict(arbitrary_types_allowed=True)


class SearchCandidate(BaseModel):
    source_id: Optional[str] = None
    source_index: Optional[int] = None
    target_id: Optional[str] = None
    target_index: Optional[int] = None
    level: Optional[str] = None
    distance: Optional[float] = None
    similarity: float = 0.0
    found_in: Union[None, str, List[str]] = None

    model_config = ConfigDict(extra="allow")


class EnrichedCandidate(BaseModel):
    id1: str
    id2: str
    title1: str
    title2: str
    category1: str
    category2: str
    folder1: Optional[str] = None
    folder2: Optional[str] = None
    solution1_text: str
    solution2_text: str
    found_in: Union[str, List[str]]
    similarity: float
    duplicate: Optional[int] = None
    reason: Optional[str] = None
    sim_level: Optional[str] = None

    model_config = ConfigDict(extra="allow")


class ClassificationCosts(BaseModel):
    total_cost: float = 0.0
    api_calls: int = 0
    tokens_used: int = 0
    classification_time: float = 0.0


class ClassificationStatistics(BaseModel):
    total_pairs: int = 0
    duplicates_found: int = 0
    duplicate_rate: float = 0.0


class ClassificationResult(BaseModel):
    classified_pairs: List[EnrichedCandidate]
    costs: ClassificationCosts
    statistics: ClassificationStatistics

    model_config = ConfigDict(arbitrary_types_allowed=True)


class LoadBaseResult(BaseModel):
    solutions_count: int
    processing_time: float
    vectorization_cost: float
    embedding_statistics: Dict[str, Any]
    index_statistics: Dict[str, Any]
    chunk_statistics: Dict[str, Any]
    results_path: Optional[str] = None
    report_path: Optional[str] = None
    embeddings_path: Optional[str] = None
    indexes_path: Optional[str] = None


class ScanBaseResult(BaseModel):
    duplicates_found: int
    candidates: List[EnrichedCandidate]
    processing_time: float
    processing_cost: float
    results_path: Optional[str] = None
    report_path: Optional[str] = None


class CheckNewResult(BaseModel):
    new_items: int
    candidates_found: int
    candidates: List[EnrichedCandidate]
    processing_time: float
    processing_cost: float
    results_path: Optional[str] = None
    report_path: Optional[str] = None
