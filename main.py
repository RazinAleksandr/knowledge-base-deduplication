"""Main entry point for knowledge base deduplication service.

Configuration-driven CLI interface using Click. All settings are managed through config.json.
"""

# Usage examples:
# # Load knowledge base (configure data_path in config.json)
# python main.py load-base

# # Scan for duplicates (configure threshold, top_k, levels in config.json)
# python main.py scan-base

# # Check new solutions (configure input, threshold, levels in config.json)
# python main.py check-new

# # Show status
# python main.py status

# # Get help
# python main.py --help
# python main.py load-base --help

import json
import os
import sys
from pathlib import Path

import click
from dotenv import load_dotenv

from src.models import (
    CheckNewResult,
    LoadBaseResult,
    PipelineConfigModel,
    ScanBaseResult,
)
from src.pipeline import DeduplicationPipeline, validate_config
from src.utils import load_config


class LoadBaseCommandResult(LoadBaseResult):
    """CLI-level alias for load-base pipeline results."""


class ScanBaseCommandResult(ScanBaseResult):
    """CLI-level alias for scan-base pipeline results."""


class CheckNewCommandResult(CheckNewResult):
    """CLI-level alias for check-new pipeline results."""


@click.group()
@click.version_option(version="1.0.0")
@click.pass_context
def cli(ctx):
    """Knowledge Base Deduplication Service.

    A machine learning service for detecting duplicate articles in knowledge bases
    using semantic similarity and GPT classification.

    All configuration is managed through config.json file.
    No command-line arguments needed - everything is configured in the config file.

    Configuration file path can be set via KB_DEDUP_CONFIG_PATH environment variable.
    Default: options/config.json

    Available commands:
    • load-base: Load, preprocess, vectorize, and build indexes
    • scan-base: Scan entire knowledge base for duplicates
    • check-new: Check new solutions against existing base
    • status: Show current pipeline status
    • help-config: Show quick configuration overview
    • config-help: Show detailed configuration help with descriptions
    """
    # Ensure context object exists
    ctx.ensure_object(dict)

    # Load configuration from environment variable or default path
    config_path_str = os.getenv("KB_DEDUP_CONFIG_PATH", "options/config.json")
    config_path = Path(config_path_str)

    if config_path.exists():
        config = load_config(str(config_path))
        ctx.obj["config"] = config
    else:
        click.echo(
            click.style(
                f"Error: Config file not found at {config_path}. "
                f"Please ensure the file exists or set KB_DEDUP_CONFIG_PATH environment variable.",
                fg="red",
            ),
            err=True,
        )
        sys.exit(1)

    # Load .env file if exists
    load_dotenv(override=True)

    # Add API key to config
    ctx.obj["config"].api.openai_api_key = os.getenv("OPENAI_API_KEY")

    # Validate configuration
    if not validate_config(ctx.obj["config"]):
        click.echo("Error: Invalid configuration", err=True)
        sys.exit(1)

    # Get output directory from config
    output_dir = ctx.obj["config"].pipeline.output_dir
    ctx.obj["output_dir"] = str(output_dir)

    # Initialize pipeline
    ctx.obj["pipeline"] = DeduplicationPipeline(
        ctx.obj["config"], ctx.obj["output_dir"]
    )


@cli.command()
@click.pass_context
def load_base(ctx):
    """Load, preprocess, vectorize, and build indexes for knowledge base.

    Downloads, validates, and processes the knowledge base data.
    Generates embeddings using OpenAI API and builds ANN indexes for
    fast semantic similarity search.

    Configuration is read from config.json commands.load_base section.
    """
    try:
        config: PipelineConfigModel = ctx.obj["config"]

        cmd_config = config.commands.load_base
        data_path = cmd_config.data_path
        if not data_path:
            click.echo(
                click.style(
                    "Error: data_path not configured in config.json commands.load_base section",
                    fg="red",
                ),
                err=True,
            )
            sys.exit(1)

        if not Path(data_path).exists():
            click.echo(
                click.style(f"Error: Data file not found: {data_path}", fg="red"),
                err=True,
            )
            sys.exit(1)

        # Prepare run-specific configuration copy with overrides applied
        config_for_run = config.model_copy(deep=True)

        if cmd_config.embedding_model:
            config_for_run.vectorization.embedding_model = cmd_config.embedding_model
        if cmd_config.batch_size:
            config_for_run.vectorization.batch_size = cmd_config.batch_size
        if cmd_config.levels:
            config_for_run.vectorization.levels = list(cmd_config.levels)
        if cmd_config.chunk_size:
            config_for_run.preprocessing.chunk_size = cmd_config.chunk_size
        if cmd_config.index_metric:
            config_for_run.indexing.metric = cmd_config.index_metric
        if cmd_config.n_trees:
            config_for_run.indexing.n_trees = cmd_config.n_trees

        pipeline_for_run = DeduplicationPipeline(config_for_run, ctx.obj["output_dir"])

        click.echo("Loading, vectorizing, and building indexes...")
        result = pipeline_for_run.run_load_base(str(data_path))
        command_result = LoadBaseCommandResult.model_validate(result.model_dump())

        click.echo(click.style("✓ Load-base completed successfully!", fg="green"))

        solutions_count = command_result.solutions_count
        cost = command_result.vectorization_cost
        time_taken = command_result.processing_time

        click.echo(
            f"  Solutions: {solutions_count} | Cost: ${cost:.4f} | Time: {time_taken:.1f}s"
        )

        embedding_stats = command_result.embedding_statistics or {}
        if embedding_stats:
            levels = embedding_stats.get("levels", [])
            level_display = ", ".join(levels) if levels else "N/A"
            model_name = embedding_stats.get("embedding_model", "N/A")
            click.echo(f"  Model: {model_name} | Levels: {level_display}")

        index_stats = command_result.index_statistics or {}
        if index_stats:
            total_indexes = index_stats.get("total_indexes", 0)
            click.echo(f"  Indexes: {total_indexes} built | Ready for search")

        return command_result

    except Exception as e:
        click.echo(click.style(f"Error: {e}", fg="red"), err=True)
        sys.exit(1)


@cli.command()
@click.pass_context
def scan_base(ctx):
    """Scan existing knowledge base for duplicate articles.

    Performs similarity search and GPT classification to identify
    duplicate and near-duplicate articles within the knowledge base.

    Configuration is read from config.json commands.scan_base section.
    """
    try:
        config: PipelineConfigModel = ctx.obj["config"]
        pipeline: DeduplicationPipeline = ctx.obj["pipeline"]

        cmd_config = config.commands.scan_base
        threshold = (
            cmd_config.threshold
            if cmd_config.threshold is not None
            else config.search.default_similarity_threshold
        )
        top_k = (
            cmd_config.top_k
            if cmd_config.top_k is not None
            else config.search.default_top_k
        )
        configured_levels = cmd_config.levels or config.search.default_levels
        levels = list(configured_levels)
        if "all" in levels:
            levels = ["title", "solution", "chunks"]

        click.echo("Scanning knowledge base for duplicates...")

        with click.progressbar(length=100, label="Processing") as bar:
            result = pipeline.run_scan_base(
                similarity_threshold=threshold,
                top_k=top_k,
                levels=levels,
            )
            bar.update(100)

        command_result = ScanBaseCommandResult.model_validate(result.model_dump())

        duplicates_found = command_result.duplicates_found
        gpt_confirmed = sum(
            1 for candidate in command_result.candidates if candidate.duplicate == 1
        )
        processing_cost = command_result.processing_cost

        click.echo(click.style("✓ Scan completed successfully!", fg="green"))
        click.echo(
            f"  Candidates: {duplicates_found} | GPT confirmed: {gpt_confirmed} | Cost: ${processing_cost:.4f}"
        )

        return command_result

    except Exception as e:
        click.echo(click.style(f"Error: {e}", fg="red"), err=True)
        sys.exit(1)


@cli.command()
@click.pass_context
def check_new(ctx):
    """Check new solutions for duplicates in existing knowledge base.

    Compares new solutions against the existing knowledge base to identify
    potential duplicates before adding them to the knowledge base.

    Configuration is read from config.json commands.check_new section.
    """
    try:
        config: PipelineConfigModel = ctx.obj["config"]
        pipeline: DeduplicationPipeline = ctx.obj["pipeline"]

        cmd_config = config.commands.check_new
        input_path = cmd_config.input
        if not input_path:
            click.echo(
                click.style(
                    "Error: input not configured in config.json commands.check_new section",
                    fg="red",
                ),
                err=True,
            )
            sys.exit(1)

        if not Path(input_path).exists():
            click.echo(
                click.style(f"Error: Input file not found: {input_path}", fg="red"),
                err=True,
            )
            sys.exit(1)

        threshold = (
            cmd_config.threshold
            if cmd_config.threshold is not None
            else config.search.default_similarity_threshold
        )
        top_k = (
            cmd_config.top_k
            if cmd_config.top_k is not None
            else config.search.default_top_k
        )
        configured_levels = cmd_config.levels or config.search.default_levels
        levels = list(configured_levels)
        if "all" in levels:
            levels = ["title", "solution", "chunks"]

        click.echo(f"Loading new solutions from {input_path}...")
        with open(input_path, "r") as f:
            new_solutions = json.load(f)

        click.echo(f"Checking {len(new_solutions)} new solutions for duplicates...")

        with click.progressbar(length=100, label="Processing") as bar:
            result = pipeline.run_check_new(
                new_solutions=new_solutions,
                similarity_threshold=threshold,
                top_k=top_k,
                levels=levels,
            )
            bar.update(100)

        command_result = CheckNewCommandResult.model_validate(result.model_dump())

        new_duplicates = command_result.candidates_found
        confirmed_duplicates = sum(
            1 for candidate in command_result.candidates if candidate.duplicate == 1
        )
        processing_cost = command_result.processing_cost

        click.echo(click.style("✓ Check completed successfully!", fg="green"))
        click.echo(
            f"  Checked: {len(new_solutions)} | Candidates: {new_duplicates} | GPT confirmed: {confirmed_duplicates} | Cost: ${processing_cost:.4f}"
        )

        return command_result

    except Exception as e:
        click.echo(click.style(f"Error: {e}", fg="red"), err=True)
        sys.exit(1)


@cli.command()
@click.pass_context
def config_help(ctx):
    """Show detailed configuration help with descriptions.

    Displays all configuration parameters with their descriptions,
    valid values, and usage examples.
    """
    try:
        config: PipelineConfigModel = ctx.obj["config"]
        config_dict = config.model_dump()
        extras = getattr(config, "model_extra", {}) or {}
        if extras:
            config_dict.update(extras)

        click.echo(click.style("Configuration Help", fg="blue", bold=True))
        click.echo("=" * 50)

        # Show main description
        if "_description" in config_dict:
            click.echo(f"\n{config_dict['_description']}")

        # Process each section
        for section_name, section_data in config_dict.items():
            if section_name.startswith("_"):
                continue

            click.echo(f"\n{click.style(section_name.upper(), fg='green', bold=True)}")

            # Show section comment if exists
            if isinstance(section_data, dict) and "_comment" in section_data:
                click.echo(f"  {section_data['_comment']}")

            # Show parameters
            if not isinstance(section_data, dict):
                continue

            for param_name, param_value in section_data.items():
                if param_name.startswith("_"):
                    continue

                # Get parameter comment
                comment_key = f"_{param_name}_comment"
                comment = section_data.get(comment_key, "No description available")

                # Format value display
                if isinstance(param_value, list):
                    suffix = " (options)" if param_name.endswith("_options") else ""
                    value_str = f"[{', '.join(map(str, param_value))}]" + suffix
                elif isinstance(param_value, bool):
                    value_str = str(param_value).lower()
                else:
                    value_str = str(param_value)

                click.echo(f"  {click.style(param_name, fg='yellow')}: {value_str}")
                click.echo(f"    {comment}")

        click.echo(
            f"\n{click.style('Tip:', fg='cyan')} Modify options/config.json to change these settings"
        )

    except Exception as e:
        click.echo(click.style(f"Error: {e}", fg="red"), err=True)
        sys.exit(1)


@cli.command()
@click.pass_context
def help_config(ctx):
    """Show quick configuration overview.

    Displays current configuration values without detailed descriptions.
    """
    try:
        config: PipelineConfigModel = ctx.obj["config"]
        config_dict = config.model_dump()

        click.echo(click.style("Current Configuration", fg="blue", bold=True))
        click.echo("=" * 40)

        # Show key settings only
        key_sections = ["pipeline", "vectorization", "search", "classification"]

        for section in key_sections:
            section_data = config_dict.get(section)
            if section_data is None:
                continue

            click.echo(f"\n{click.style(section.upper(), fg='green')}:")

            if isinstance(section_data, dict):
                for param, value in section_data.items():
                    if param.startswith("_"):
                        continue
                    if isinstance(value, list):
                        suffix = " (options)" if param.endswith("_options") else ""
                        value_str = f"[{', '.join(map(str, value))}]" + suffix
                    else:
                        value_str = str(value)
                    click.echo(f"  {param}: {value_str}")
            else:
                click.echo(f"  value: {section_data}")

        click.echo(
            f"\n{click.style('Full help:', fg='cyan')} python main.py config-help"
        )

    except Exception as e:
        click.echo(click.style(f"Error: {e}", fg="red"), err=True)
        sys.exit(1)


@cli.command()
@click.pass_context
def status(ctx):
    """Show current pipeline status and configuration.

    Displays information about the current configuration and
    available artifacts in the output directory.
    """
    try:
        output_dir = Path(ctx.obj["output_dir"])
        config: PipelineConfigModel = ctx.obj["config"]

        click.echo(click.style("Pipeline Status", fg="blue", bold=True))
        click.echo("=" * 40)

        # Configuration info
        click.echo(
            f"Config: {config.vectorization.embedding_model} | Chunk: {config.preprocessing.chunk_size} | Log: {config.pipeline.log_level}"
        )
        click.echo(f"Output: {output_dir}")

        # Check for artifacts
        click.echo("\nArtifacts:")
        artifacts = {
            "load_base_results.json": output_dir / "load_base_results.json",
            "embeddings/": output_dir / "embeddings",
            "indexes/": output_dir / "indexes",
        }

        for name, path in artifacts.items():
            status = "✓" if path.exists() else "✗"
            color = "green" if path.exists() else "red"
            click.echo(f"  {click.style(status, fg=color)} {name}")

        # Check for reports
        reports_dir = output_dir / "reports"
        if reports_dir.exists():
            report_files = list(reports_dir.glob("*.json"))
            click.echo(f"\nReports: {len(report_files)} files")

    except Exception as e:
        click.echo(click.style(f"Error: {e}", fg="red"), err=True)
        sys.exit(1)


if __name__ == "__main__":
    cli()
