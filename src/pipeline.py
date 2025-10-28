"""
Main pipeline orchestrator for knowledge base deduplication service.

Coordinates the execution of all pipeline stages in the correct order.
"""

import logging
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

from pydantic import ValidationError

from .classification import Classifier
from .dataload import DataLoader
from .indexing import Indexer
from .metrics import Metrics
from .models import (
    CheckNewResult,
    EnrichedCandidate,
    IndexBuildResult,
    KnowledgeBaseDataset,
    KnowledgeBaseItem,
    LoadBaseResult,
    PipelineConfigModel,
    PreprocessedDataset,
    PreprocessedItem,
    ScanBaseResult,
    SearchCandidate,
    TextChunk,
    VectorizationResult,
)
from .preprocessing import Preprocessor
from .search import Search
from .utils import setup_enhanced_logging
from .vectorization import Vectorizer


class DeduplicationPipeline:
    """Main pipeline orchestrator for knowledge base deduplication.

    Coordinates the execution of all pipeline stages in the correct order.
    """

    def __init__(
        self,
        config: Union[PipelineConfigModel, Dict[str, Any]],
        output_dir: Optional[str] = None,
    ):
        """Initialize pipeline with configuration.

        Args:
            config: Pipeline configuration dictionary
            output_dir: Base directory for output files
        """
        if isinstance(config, PipelineConfigModel):
            self.config = config
        else:
            self.config = PipelineConfigModel.model_validate(config)

        resolved_output_dir = output_dir or self.config.pipeline.output_dir
        self.output_dir = str(resolved_output_dir)

        # Setup enhanced logging system
        self.logging_manager = setup_enhanced_logging(
            output_dir=self.output_dir, log_level=self.config.pipeline.log_level
        )

        # Use enhanced logging for pipeline operations
        self.logger = self.logging_manager.get_logger("pipeline")
        self.metrics = Metrics()

    def load_knowledge_base(
        self, data_path: str, raw_input: bool = False
    ) -> KnowledgeBaseDataset:
        """Load and validate knowledge base data.

        Args:
            data_path: Path to knowledge base JSON file
            raw_input: Whether to transform hierarchical data to flat format

        Returns:
            KnowledgeBaseDataset: Loaded and validated data
        """
        # Log service start
        self.logging_manager.log_service_start(
            "data_loading", data_path=data_path, raw_input=raw_input
        )

        try:
            # Load and validate data
            data = DataLoader.load(data_path, raw_input=raw_input)

            # Get statistics
            stats = DataLoader.get_statistics(data)

            # Enhanced logging with structured data
            self.logging_manager.log_metrics("data_loading", stats)
            self.logging_manager.log_service_end(
                "data_loading",
                total_items=stats.get("total_items", 0),
                categories=stats.get("categories", 0),
                folders=stats.get("folders", 0),
                has_solution_ids=stats.get("has_solution_ids", False),
                avg_title_length=stats.get("avg_title_length", 0),
                avg_description_length=stats.get("avg_description_length", 0),
            )

            return data

        except Exception as e:
            self.logging_manager.log_error(
                "data_loading", e, f"Failed to load {data_path}"
            )
            raise

    def preprocess_data(self, data: KnowledgeBaseDataset) -> PreprocessedDataset:
        """Preprocess loaded data (cleaning, chunking).

        Args:
            data: Raw knowledge base data

        Returns:
            PreprocessedDataset: Preprocessed data
        """
        # Log service start
        self.logging_manager.log_service_start(
            "preprocessing",
            total_items=len(data.items),
            chunk_size=self.config.preprocessing.chunk_size,
            chunk_overlap=self.config.preprocessing.chunk_overlap,
        )

        try:
            # Run preprocessing with config parameters
            preprocessed_data = Preprocessor.preprocess(
                data=data,
                chunk_size=self.config.preprocessing.chunk_size,
                chunk_overlap=self.config.preprocessing.chunk_overlap,
                max_title_length=self.config.preprocessing.max_title_length,
                max_solution_length=self.config.preprocessing.max_solution_length,
            )

            # Get statistics
            chunk_stats = Preprocessor.get_statistics(preprocessed_data)

            # Enhanced logging with structured data
            self.logging_manager.log_metrics("preprocessing", chunk_stats)
            self.logging_manager.log_service_end(
                "preprocessing",
                total_items=chunk_stats.get("total_items", 0),
                total_chunks=chunk_stats.get("total_chunks", 0),
                avg_chunks_per_item=chunk_stats.get("avg_chunks_per_item", 0),
                avg_chunk_length=chunk_stats.get("avg_chunk_length", 0),
                min_chunk_length=chunk_stats.get("min_chunk_length", 0),
                max_chunk_length=chunk_stats.get("max_chunk_length", 0),
            )

            return preprocessed_data

        except Exception as e:
            self.logging_manager.log_error(
                "preprocessing", e, "Failed to preprocess data"
            )
            raise

    def vectorize_data(self, data: PreprocessedDataset) -> VectorizationResult:
        """Generate embeddings for preprocessed data.

        Args:
            data: Preprocessed data

        Returns:
            VectorizationResult: Vectorization results and embeddings
        """
        # Log service start
        self.logging_manager.log_service_start(
            "vectorization",
            total_items=len(data.items),
            embedding_model=self.config.vectorization.embedding_model,
            batch_size=self.config.vectorization.batch_size,
            levels=self.config.vectorization.levels,
        )

        try:
            # Get vectorization parameters from config
            levels = list(self.config.vectorization.levels)
            embedding_model = self.config.vectorization.embedding_model
            batch_size = self.config.vectorization.batch_size
            api_timeout = self.config.vectorization.api_timeout
            max_retries = self.config.vectorization.max_retries
            api_key = self.config.api.openai_api_key

            # Generate embeddings
            result = Vectorizer.vectorize(
                data=data,
                levels=levels,
                embedding_model=embedding_model,
                batch_size=batch_size,
                api_key=api_key,
                api_timeout=api_timeout,
                max_retries=max_retries,
            )

            embeddings = result.embeddings
            costs = result.costs
            stats = result.statistics

            # Validate embeddings
            if not Vectorizer.validate_embeddings(embeddings):
                raise ValueError("Embedding validation failed")

            # Enhanced logging with structured data
            self.logging_manager.log_metrics("vectorization", stats)
            self.logging_manager.log_operation(
                "vectorization",
                "embedding_generation_completed",
                total_cost=costs.total_cost,
                api_calls=costs.api_calls,
                tokens_used=costs.tokens_used,
            )
            self.logging_manager.log_service_end(
                "vectorization",
                embedding_model=stats.get("embedding_model", ""),
                levels=stats.get("levels", []),
                total_cost=costs.total_cost,
                api_calls=costs.api_calls,
                tokens_used=costs.tokens_used,
            )

            return result

        except Exception as e:
            self.logging_manager.log_error(
                "vectorization", e, "Failed to vectorize data"
            )
            raise

    def build_indexes(
        self, embeddings: Dict[str, Any], preprocessed_data: PreprocessedDataset
    ) -> IndexBuildResult:
        """Build ANN indexes for fast similarity search.

        Args:
            embeddings: Generated embeddings

        Returns:
            Indexer: Built indexer with indexes
        """
        # Log service start
        self.logging_manager.log_service_start(
            "indexing",
            total_levels=len(embeddings),
            metric=self.config.indexing.metric,
            n_trees=self.config.indexing.n_trees,
        )

        try:
            # Build indexes
            index_dir = Path(self.output_dir) / "indexes"
            result = Indexer.build(
                embeddings=embeddings,
                preprocessed_data=preprocessed_data,
                metric=self.config.indexing.metric,
                n_trees=self.config.indexing.n_trees,
                index_dir=str(index_dir),
            )

            # Validate indexes
            if not Indexer.validate(result):
                raise ValueError("Index validation failed")

            # Enhanced logging with structured data
            self.logging_manager.log_metrics("indexing", result.statistics)
            self.logging_manager.log_service_end(
                "indexing",
                total_indexes=result.statistics.get("total_indexes", 0),
                levels=result.statistics.get("levels", []),
                metric=result.statistics.get("metric", ""),
                n_trees=result.statistics.get("n_trees", 0),
            )

            return result

        except Exception as e:
            self.logging_manager.log_error("indexing", e, "Failed to build indexes")
            raise

    def classify_candidates(
        self, candidates: List[EnrichedCandidate]
    ) -> List[EnrichedCandidate]:
        """Classify candidate pairs using GPT.

        Args:
            candidates: List of candidate pairs

        Returns:
            List[Dict[str, Any]]: Classified pairs
        """
        # Log service start
        self.logging_manager.log_service_start(
            "classification",
            total_candidates=len(candidates),
            model=self.config.classification.model,
            batch_size=self.config.classification.batch_size,
            temperature=self.config.classification.temperature,
        )

        try:
            # Get classification configuration
            classification_config = self.config.classification
            api_config = self.config.api

            # Run GPT classification
            classification_result = Classifier.classify_candidates(
                candidates=candidates,
                model=classification_config.model,
                api_key=api_config.openai_api_key,
                batch_size=classification_config.batch_size,
                max_retries=classification_config.max_retries,
                api_timeout=30,
                temperature=classification_config.temperature,
                max_tokens=classification_config.max_tokens,
            )

            classified_pairs = classification_result.classified_pairs
            classification_costs = classification_result.costs
            classification_stats = classification_result.statistics

            # Update metrics
            self.metrics.update_costs(
                vectorization_cost=None,  # Keep existing vectorization cost
                classification_cost=classification_costs.total_cost,
            )
            self.metrics.update_duplicate_counts(
                sim_found=len(candidates),
                gpt_found=classification_stats.duplicates_found,
            )

            # Enhanced logging with structured data
            self.logging_manager.log_metrics("classification", classification_stats)
            self.logging_manager.log_operation(
                "classification",
                "gpt_classification_completed",
                total_pairs=classification_stats.total_pairs,
                duplicates_found=classification_stats.duplicates_found,
                duplicate_rate=classification_stats.duplicate_rate,
                total_cost=classification_costs.total_cost,
            )
            self.logging_manager.log_service_end(
                "classification",
                total_pairs=classification_stats.total_pairs,
                duplicates_found=classification_stats.duplicates_found,
                duplicate_rate=classification_stats.duplicate_rate,
                total_cost=classification_costs.total_cost,
            )

            return classified_pairs

        except Exception as e:
            self.logging_manager.log_error(
                "classification", e, "Failed to classify candidates"
            )
            raise

    def run_load_base(self, data_path: str) -> LoadBaseResult:
        """Load, preprocess, vectorize, and build indexes for knowledge base.

        Args:
            data_path: Path to knowledge base JSON file

        Returns:
            LoadBaseResult: Loading results and metrics
        """
        # Log pipeline start
        self.logging_manager.log_service_start(
            "pipeline",
            operation="load_base",
            data_path=data_path,
            raw_input=self.config.commands.load_base.raw_input,
        )

        # Log endpoint start
        self.logging_manager.log_endpoint_start(
            "load-base",
            data_path=data_path,
            raw_input=self.config.commands.load_base.raw_input,
            config_overrides={
                "embedding_model": self.config.commands.load_base.embedding_model,
                "chunk_size": self.config.commands.load_base.chunk_size,
                "levels": self.config.commands.load_base.levels,
            },
        )

        try:
            # Get raw_input setting from config
            raw_input_flag = self.config.commands.load_base.raw_input
            raw_input = bool(raw_input_flag) if raw_input_flag is not None else False

            # Load and validate data
            self.metrics.start_stage("data_loading")
            data = self.load_knowledge_base(data_path, raw_input=raw_input)
            self.metrics.end_stage("data_loading")

            # Preprocess data
            self.metrics.start_stage("preprocessing")
            preprocessed_data = self.preprocess_data(data)
            self.metrics.end_stage("preprocessing")

            # Vectorize data
            self.metrics.start_stage("vectorization")
            vectorization_result = self.vectorize_data(preprocessed_data)
            # Update metrics with vectorization cost
            self.metrics.update_costs(
                vectorization_cost=vectorization_result.costs.total_cost,
                classification_cost=0.0,
            )
            self.metrics.end_stage("vectorization")

            # Build indexes
            self.metrics.start_stage("indexing")
            index_result = self.build_indexes(
                vectorization_result.embeddings, preprocessed_data
            )
            self.metrics.end_stage("indexing")

            # Save all artifacts
            solutions_path, embeddings_dir, indexes_dir = (
                self._save_load_base_artifacts(
                    preprocessed_data=preprocessed_data,
                    vectorization_result=vectorization_result,
                    index_result=index_result,
                )
            )

            # Get statistics
            processing_summary = self.metrics.get_processing_summary()
            index_stats = index_result.statistics
            chunk_stats = Preprocessor.get_statistics(preprocessed_data)

            stats = {
                "solutions_count": len(preprocessed_data),
                "processing_time": (
                    processing_summary.get("total_time", 0) if processing_summary else 0
                ),
                "vectorization_cost": vectorization_result.costs.total_cost,
                "embedding_statistics": vectorization_result.statistics,
                "index_statistics": index_stats,
                "chunk_statistics": chunk_stats,
            }
            load_result = LoadBaseResult(**stats)

            # Generate final report
            report_path = Path(self.output_dir) / "load_base_final_report.json"
            self.metrics.generate_final_report(
                [], str(report_path)
            )  # Empty list since no candidates in load_base
            self.metrics

            load_result.results_path = str(solutions_path)
            load_result.report_path = str(report_path)
            load_result.embeddings_path = str(embeddings_dir)
            load_result.indexes_path = str(indexes_dir)

            # Enhanced logging with structured data
            self.logging_manager.log_service_end(
                "pipeline", operation="load_base", **stats
            )

            # Log performance metrics
            processing_summary = self.metrics.get_processing_summary()
            self.logging_manager.log_metrics(
                "metrics", processing_summary, operation="load-base"
            )

            # Log endpoint completion
            self.logging_manager.log_endpoint_end(
                "load-base",
                solutions_count=stats["solutions_count"],
                processing_time=stats["processing_time"],
                vectorization_cost=stats["vectorization_cost"],
                results_path=str(solutions_path),
                embeddings_path=str(embeddings_dir),
                indexes_path=str(indexes_dir),
                report_path=str(report_path),
            )

            return load_result

        except Exception as e:
            self.logging_manager.log_error(
                "pipeline", e, f"Failed to run load_base with {data_path}"
            )
            self.logging_manager.log_endpoint_error(
                "load-base", e, f"Failed to run load_base with {data_path}"
            )
            raise

    def run_scan_base(
        self,
        similarity_threshold: float = 0.8,
        top_k: int = 5,
        levels: List[str] = ["solution"],
    ) -> ScanBaseResult:
        """Run duplicate scanning on existing knowledge base.

        Args:
            similarity_threshold: Minimum similarity for candidates
            top_k: Number of nearest neighbors to retrieve
            levels: Text levels to search across

        Returns:
            ScanBaseResult: Scanning results
        """
        self.logging_manager.log_service_start(
            "pipeline",
            operation="scan_base",
            similarity_threshold=similarity_threshold,
            top_k=top_k,
            levels=levels,
        )

        # Log endpoint start
        self.logging_manager.log_endpoint_start(
            "scan-base",
            similarity_threshold=similarity_threshold,
            top_k=top_k,
            levels=levels,
            overwrite=self.config.commands.scan_base.overwrite,
        )
        self.metrics.start_stage("scan_base")

        # Load base artifacts
        self.metrics.start_stage("load_base_artifacts")
        base_data, embeddings, indexer_wrapper = self._load_base_artifacts(levels)
        self.metrics.end_stage("load_base_artifacts")

        # Run search within the base (find duplicates between existing items)
        self.metrics.start_stage("similarity_search")
        all_candidates = self._search_items(
            data=base_data,
            query_embeddings=embeddings,
            indexer_wrapper=indexer_wrapper,
            base_embeddings=embeddings,
            levels=levels,
            similarity_threshold=similarity_threshold,
            top_k=top_k,
            progress_desc="Scanning base for duplicates",
        )
        self.metrics.end_stage("similarity_search")

        # Process candidates: aggregate (threshold filtering already done in search_single_item)
        self.metrics.start_stage("candidate_processing")
        aggregated_candidates = Search.aggregate_candidates(all_candidates)

        # Enrich candidates with full context
        enriched_candidates = Search.enrich_candidates(
            candidates=aggregated_candidates,
            base_data=base_data,
            new_data=None,  # scan_base: all from base_data
        )

        # Deduplicate enriched candidates to remove duplicate pairs (A↔B and B↔A)
        deduplicated_candidates = Search._deduplicate_enriched_candidates(
            enriched_candidates
        )
        self.metrics.end_stage("candidate_processing")

        # Update metrics with similarity search results
        self.metrics.update_duplicate_counts(
            sim_found=len(deduplicated_candidates),  # Candidates from similarity search
            gpt_found=0,  # Will be updated by classification if enabled
        )

        # Run GPT classification if enabled
        classification_config = self.config.classification
        if classification_config.enabled:
            self.metrics.start_stage("classification")
            final_candidates = self.classify_candidates(deduplicated_candidates)
            self.metrics.end_stage("classification")
        else:
            final_candidates = deduplicated_candidates

        # Get processing cost from metrics
        processing_summary = self.metrics.get_processing_summary()
        total_cost = processing_summary.get("total_processing_cost", 0.0)

        # Calculate confirmed duplicates
        gpt_confirmed = sum(
            1 for candidate in final_candidates if candidate.duplicate == 1
        )

        # Save results
        scan_result = ScanBaseResult(
            duplicates_found=len(final_candidates),
            candidates=final_candidates,
            processing_time=processing_summary.get("total_time", 0.0),
            processing_cost=total_cost,
        )

        # Save results
        overwrite = self.config.commands.scan_base.overwrite
        if overwrite is None:
            overwrite = False  # Default to False (timestamped files)

        if overwrite:
            # Use default names
            results_filename = "scan_base_results.json"
            report_filename = "scan_base_final_report.json"
        else:
            # Add timestamp
            timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            results_filename = f"scan_base_results_{timestamp}.json"
            report_filename = f"scan_base_final_report_{timestamp}.json"

        results_path = Path(self.output_dir) / results_filename
        Search.save(scan_result.candidates, str(results_path))

        # Generate final report
        report_path = Path(self.output_dir) / report_filename
        self.metrics.generate_final_report(scan_result.candidates, str(report_path))

        scan_result.results_path = str(results_path)
        scan_result.report_path = str(report_path)

        self.metrics.end_stage("scan_base")

        # Enhanced logging with structured data
        self.logging_manager.log_service_end(
            "pipeline",
            operation="scan_base",
            candidates_found=len(deduplicated_candidates),
            duplicates_confirmed=gpt_confirmed,
            processing_cost=total_cost,
        )

        # Log performance metrics
        self.logging_manager.log_metrics(
            "metrics", processing_summary, operation="scan-base"
        )

        # Log endpoint completion
        self.logging_manager.log_endpoint_end(
            "scan-base",
            candidates_found=len(deduplicated_candidates),
            duplicates_confirmed=gpt_confirmed,
            processing_cost=total_cost,
            processing_time=processing_summary.get("total_time", 0.0),
            results_path=str(results_path),
            report_path=str(report_path),
            overwrite=overwrite,
        )

        return scan_result

    def run_check_new(
        self,
        new_solutions: List[Dict[str, Any]],
        similarity_threshold: float = 0.8,
        top_k: int = 5,
        levels: List[str] = ["solution"],
    ) -> CheckNewResult:
        """Check new solutions for duplicates in existing knowledge base.

        Args:
            new_solutions: List of new solutions to check
            similarity_threshold: Minimum similarity for candidates
            top_k: Number of nearest neighbors to retrieve
            levels: Text levels to search across

        Returns:
            CheckNewResult: Check results
        """
        self.logging_manager.log_service_start(
            "pipeline",
            operation="check_new",
            new_items_count=len(new_solutions),
            similarity_threshold=similarity_threshold,
            top_k=top_k,
            levels=levels,
        )

        # Log endpoint start
        self.logging_manager.log_endpoint_start(
            "check-new",
            new_items_count=len(new_solutions),
            similarity_threshold=similarity_threshold,
            top_k=top_k,
            levels=levels,
            overwrite=self.config.commands.check_new.overwrite,
        )
        self.metrics.start_stage("check_new")

        # Load base artifacts
        self.metrics.start_stage("load_base_artifacts")
        base_data, embeddings, indexer_wrapper = self._load_base_artifacts(levels)
        self.metrics.end_stage("load_base_artifacts")

        # Preprocess and vectorize new items
        self.metrics.start_stage("prepare_new_items")
        new_preprocessed, query_result = self._prepare_new_items(new_solutions, levels)
        query_embeddings = query_result.embeddings
        vectorization_costs = query_result.costs

        # Update metrics with vectorization cost
        self.metrics.update_costs(
            vectorization_cost=vectorization_costs.total_cost,
            classification_cost=0.0,
        )
        self.metrics.end_stage("prepare_new_items")

        # Run search for all new items
        self.metrics.start_stage("similarity_search")
        all_candidates = self._search_items(
            data=new_preprocessed,
            query_embeddings=query_embeddings,
            indexer_wrapper=indexer_wrapper,
            base_embeddings=embeddings,
            levels=levels,
            similarity_threshold=similarity_threshold,
            top_k=top_k,
            progress_desc="Checking new solutions for duplicates",
        )
        self.metrics.end_stage("similarity_search")

        # Process candidates: aggregate (threshold filtering already done in search_single_item)
        self.metrics.start_stage("candidate_processing")
        aggregated_candidates = Search.aggregate_candidates(all_candidates)

        # Enrich candidates with full context
        enriched_candidates = Search.enrich_candidates(
            candidates=aggregated_candidates,
            base_data=base_data,
            new_data=new_preprocessed,
        )

        # Deduplicate enriched candidates to remove duplicate pairs (A↔B and B↔A)
        deduplicated_candidates = Search._deduplicate_enriched_candidates(
            enriched_candidates
        )
        self.metrics.end_stage("candidate_processing")

        # Update metrics with similarity search results
        self.metrics.update_duplicate_counts(
            sim_found=len(deduplicated_candidates),  # Candidates from similarity search
            gpt_found=0,  # Will be updated by classification if enabled
        )

        # Run GPT classification if enabled
        classification_config = self.config.classification
        if classification_config.enabled:
            self.metrics.start_stage("classification")
            final_candidates = self.classify_candidates(deduplicated_candidates)
            self.metrics.end_stage("classification")
        else:
            final_candidates = deduplicated_candidates

        # Get processing cost from metrics
        processing_summary = self.metrics.get_processing_summary()
        total_cost = processing_summary.get("total_processing_cost", 0.0)

        # Calculate confirmed duplicates
        confirmed_duplicates = sum(
            1 for candidate in final_candidates if candidate.duplicate == 1
        )

        # Save results
        results = CheckNewResult(
            new_items=len(new_preprocessed),
            candidates_found=len(final_candidates),
            candidates=final_candidates,
            processing_time=processing_summary.get("total_time", 0.0),
            processing_cost=total_cost,
        )

        # Save results
        overwrite = self.config.commands.check_new.overwrite
        if overwrite is None:
            overwrite = False  # Default to False (timestamped files)

        if overwrite:
            # Use default names
            results_filename = "check_new_results.json"
            report_filename = "check_new_final_report.json"
        else:
            # Add timestamp
            timestamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
            results_filename = f"check_new_results_{timestamp}.json"
            report_filename = f"check_new_final_report_{timestamp}.json"

        results_path = Path(self.output_dir) / results_filename
        Search.save(results.candidates, str(results_path))

        # Generate final report
        report_path = Path(self.output_dir) / report_filename
        self.metrics.generate_final_report(results.candidates, str(report_path))

        results.results_path = str(results_path)
        results.report_path = str(report_path)

        self.metrics.end_stage("check_new")

        # Enhanced logging with structured data
        self.logging_manager.log_service_end(
            "pipeline",
            operation="check_new",
            new_items_checked=len(new_preprocessed),
            candidates_found=len(deduplicated_candidates),
            duplicates_confirmed=confirmed_duplicates,
            processing_cost=total_cost,
        )

        # Log performance metrics
        self.logging_manager.log_metrics(
            "metrics", processing_summary, operation="check-new"
        )

        # Log endpoint completion
        self.logging_manager.log_endpoint_end(
            "check-new",
            new_items_checked=len(new_preprocessed),
            candidates_found=len(deduplicated_candidates),
            duplicates_confirmed=confirmed_duplicates,
            processing_cost=total_cost,
            processing_time=processing_summary.get("total_time", 0.0),
            results_path=str(results_path),
            report_path=str(report_path),
            overwrite=overwrite,
        )

        return results

    def _save_load_base_artifacts(
        self,
        preprocessed_data: PreprocessedDataset,
        vectorization_result: VectorizationResult,
        index_result: IndexBuildResult,
    ) -> None:
        """Save all artifacts from load_base stage.

        Args:
            preprocessed_data: Preprocessed dataset
            vectorization_result: Vectorization artifacts
            index_result: Index building artifacts
        """
        # Save preprocessed data
        solutions_path = Path(self.output_dir) / "load_base_results.json"
        self.metrics.save_solutions(preprocessed_data, str(solutions_path))

        # Save embeddings
        embeddings_dir = Path(self.output_dir) / "embeddings"
        Vectorizer.save(
            embeddings=vectorization_result.embeddings,
            output_path=str(embeddings_dir),
            embedding_model=self.config.vectorization.embedding_model,
            costs=vectorization_result.costs,
        )

        # Save indexes
        indexes_dir = Path(self.output_dir) / "indexes"
        Indexer.save(index_result, str(indexes_dir))

        self.logging_manager.log_operation(
            "pipeline",
            "save_load_base_artifacts",
            solutions_path=str(solutions_path),
            embeddings_dir=str(embeddings_dir),
            indexes_dir=str(indexes_dir),
        )
        return solutions_path, embeddings_dir, indexes_dir

    def _load_base_artifacts(
        self, levels: List[str]
    ) -> Tuple[PreprocessedDataset, Dict[str, Any], Any]:
        """Load base artifacts (data, embeddings, indexes) and validate levels.

        Args:
            levels: Requested levels to validate

        Returns:
            Tuple[pd.DataFrame, Dict[str, Any], Any]: Base data, embeddings, and indexer wrapper
        """
        import json

        # Check artifacts exist
        solutions_path = Path(self.output_dir) / "load_base_results.json"
        embeddings_dir = Path(self.output_dir) / "embeddings"
        indexes_dir = Path(self.output_dir) / "indexes"

        if not all(
            [solutions_path.exists(), embeddings_dir.exists(), indexes_dir.exists()]
        ):
            raise FileNotFoundError(
                "Base artifacts missing. Run load-base to prepare solutions, embeddings, and indexes."
            )

        # Load base data
        with open(solutions_path, "r") as f:
            raw_items = json.load(f)

        preprocessed_items: List[PreprocessedItem] = []
        for record in raw_items:
            chunks_data = record.get("chunks", [])
            record["chunks"] = [
                chunk if isinstance(chunk, TextChunk) else TextChunk(**chunk)
                for chunk in chunks_data
            ]
            preprocessed_items.append(PreprocessedItem(**record))

        base_data = PreprocessedDataset(items=preprocessed_items)

        # Load embeddings
        embeddings = Vectorizer.load(str(embeddings_dir))

        # Load indexes
        index_result = Indexer.load(str(indexes_dir))
        indexes = index_result.indexes

        # Create indexer wrapper
        class IndexerWrapper:
            def __init__(self, indexes):
                self.indexes = indexes

            def search_single_level(
                self, level, query_vector, top_k, include_distances=False
            ):
                return indexes[level].get_nns_by_vector(
                    query_vector, top_k, include_distances=include_distances
                )

        indexer_wrapper = IndexerWrapper(indexes)

        # Validate requested levels exist
        for lvl in levels:
            if lvl not in ["title", "solution", "chunks"]:
                continue
            missing = []
            if (
                lvl not in embeddings
                or embeddings.get(lvl) is None
                or len(embeddings.get(lvl)) == 0
            ):
                missing.append("embeddings")
            if lvl not in indexes:
                missing.append("index")
            if missing:
                raise ValueError(
                    f"Requested level '{lvl}' is not available in the loaded base ({', '.join(missing)} missing). "
                    f"Rerun load-base with -l {lvl} to build {lvl} artifacts."
                )

        return base_data, embeddings, indexer_wrapper

    def _prepare_new_items(
        self, new_solutions: List[Dict[str, Any]], levels: List[str]
    ) -> Tuple[PreprocessedDataset, VectorizationResult]:
        """Preprocess and vectorize new items.

        Args:
            new_solutions: List of new solutions
            levels: Text levels to vectorize

        Returns:
            Tuple[PreprocessedDataset, VectorizationResult]: Preprocessed data and vectorization result
        """
        kb_items: List[KnowledgeBaseItem] = []
        for idx, item in enumerate(new_solutions):
            payload = {
                **item,
                "solution_id": item.get("solution_id") or f"new_item_{idx}",
                "title": item.get("title", ""),
                "description_text": item.get("description_text", ""),
                "category": item.get("category") or "Uncategorized",
            }
            kb_items.append(KnowledgeBaseItem(**payload))

        dataset = KnowledgeBaseDataset(items=kb_items)

        # Preprocess new items
        new_preprocessed = Preprocessor.preprocess(
            data=dataset,
            chunk_size=self.config.preprocessing.chunk_size,
            chunk_overlap=self.config.preprocessing.chunk_overlap,
            max_title_length=self.config.preprocessing.max_title_length,
            max_solution_length=self.config.preprocessing.max_solution_length,
        )

        # Vectorize new items
        query_result = Vectorizer.vectorize(
            data=new_preprocessed,
            levels=levels,
            embedding_model=self.config.vectorization.embedding_model,
            batch_size=self.config.vectorization.batch_size,
            api_timeout=self.config.vectorization.api_timeout,
            max_retries=self.config.vectorization.max_retries,
            api_key=self.config.api.openai_api_key,
        )

        return new_preprocessed, query_result

    def _search_items(
        self,
        data: Union[PreprocessedDataset, Sequence[PreprocessedItem]],
        query_embeddings: Dict[str, Any],
        indexer_wrapper: Any,
        base_embeddings: Dict[str, Any],
        levels: List[str],
        similarity_threshold: float,
        top_k: int,
        progress_desc: str = "Searching candidates",
    ) -> List[SearchCandidate]:
        """Search for candidates for all items in a dataset.

        Args:
            data: Preprocessed dataset (new items or base data)
            query_embeddings: Embeddings for the items to search
            indexer_wrapper: Indexer wrapper for search
            base_embeddings: Base embeddings to search against
            levels: Text levels to search
            similarity_threshold: Minimum similarity threshold
            top_k: Number of nearest neighbors
            progress_desc: Description for progress bar

        Returns:
            List[SearchCandidate]: All candidate pairs
        """
        # Log search operation start
        self.logging_manager.log_service_start(
            "search",
            total_items=(
                len(data) if isinstance(data, PreprocessedDataset) else len(list(data))
            ),
            levels=levels,
            similarity_threshold=similarity_threshold,
            top_k=top_k,
            progress_desc=progress_desc,
        )
        from tqdm import tqdm

        if isinstance(data, PreprocessedDataset):
            items = data.items
        else:
            items = list(data)

        all_candidates: List[SearchCandidate] = []

        if not items:
            return all_candidates

        chunk_offsets: List[int] = []
        total_chunks = 0
        chunk_level_embeddings = query_embeddings.get("chunks")
        if chunk_level_embeddings is not None:
            for item in items:
                chunk_offsets.append(total_chunks)
                total_chunks += len(item.chunks)
        else:
            chunk_offsets = [0] * len(items)

        # Create chunk-to-item mapping for proper chunk search
        chunk_to_item_mapping: Dict[int, int] = {}
        if "chunks" in levels and chunk_level_embeddings is not None:
            chunk_idx = 0
            for item_idx, item in enumerate(items):
                for _ in range(len(item.chunks)):
                    chunk_to_item_mapping[chunk_idx] = item_idx
                    chunk_idx += 1

        # Add progress bar for candidate processing
        skip_self = base_embeddings is query_embeddings
        for i in tqdm(range(len(items)), desc=progress_desc, unit="item"):
            # Prepare item with embeddings
            current_item = items[i]
            item_payload: Dict[str, Any] = {
                "solution_id": current_item.solution_id or f"item_{i}",
                "source_index": i,
            }

            # Add embeddings for each level
            for level in levels:
                level_embs = query_embeddings.get(level)
                if level_embs is None or len(level_embs) == 0:
                    continue

                if level in ["title", "solution"]:
                    item_payload[level] = level_embs[i]
                elif level == "chunks":
                    # For chunks, we need to extract the embeddings for this specific item
                    row_chunks = current_item.chunks
                    if row_chunks:
                        chunk_start_idx = chunk_offsets[i]
                        chunk_count = len(row_chunks)
                        item_payload[level] = [
                            level_embs[chunk_start_idx + k] for k in range(chunk_count)
                        ]

            # Search for this item
            item_candidates = Search.search_single_item(
                item=item_payload,
                indexer=indexer_wrapper,
                embeddings=base_embeddings,
                levels=levels,
                similarity_threshold=similarity_threshold,
                top_k=top_k,
                current_index=i if skip_self else None,
                chunk_to_item_mapping=(
                    chunk_to_item_mapping if "chunks" in levels else None
                ),
            )
            all_candidates.extend(item_candidates)

        # Log search operation completion
        self.logging_manager.log_service_end(
            "search",
            total_items_searched=len(items),
            total_candidates_found=len(all_candidates),
            avg_candidates_per_item=len(all_candidates) / len(items) if items else 0,
            levels_searched=levels,
            similarity_threshold=similarity_threshold,
            top_k=top_k,
        )

        return all_candidates


def create_default_config() -> PipelineConfigModel:
    """Create default pipeline configuration.

    Returns:
        PipelineConfigModel: Default configuration
    """
    return PipelineConfigModel()


def validate_config(config: Union[PipelineConfigModel, Dict[str, Any]]) -> bool:
    """Validate pipeline configuration.

    Args:
        config: Configuration to validate

    Returns:
        bool: True if configuration is valid
    """
    try:
        cfg = (
            config
            if isinstance(config, PipelineConfigModel)
            else PipelineConfigModel.model_validate(config)
        )
    except ValidationError as exc:
        print(f"Configuration validation error: {exc}")
        return False

    # Validate specific parameters
    try:
        # Preprocessing validation
        if cfg.preprocessing.chunk_size <= 0:
            print("chunk_size must be positive")
            return False

        if cfg.preprocessing.chunk_overlap < 0:
            print("chunk_overlap must be non-negative")
            return False

        # Search validation
        threshold = cfg.search.default_similarity_threshold
        if not (0 <= threshold <= 1):
            print("similarity_threshold must be between 0 and 1")
            return False

        # Classification validation
        if not (0 <= cfg.classification.temperature <= 2):
            print("temperature must be between 0 and 2")
            return False

        return True

    except Exception as e:
        print(f"Configuration validation error: {e}")
        return False
