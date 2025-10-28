"""GPT classification module for knowledge base deduplication service.

Handles zero-shot classification of candidate pairs using OpenAI GPT models.
"""

import json
import logging
import re
import time
from pathlib import Path
from typing import Any, Dict, Optional, Sequence, Tuple, List

import tiktoken
from tqdm import tqdm

# OpenAI SDK v1.x
from openai import OpenAI
from openai.types.chat.chat_completion import ChatCompletion
from openai.types.chat.chat_completion_message import ChatCompletionMessage
from openai.types.responses import Response as ResponsesResponse

from .models import (
    ClassificationCosts,
    ClassificationResult,
    ClassificationStatistics,
    EnrichedCandidate,
)


class Classifier:
    """Performs zero-shot classification of candidate duplicate pairs using GPT.

    Default model: gpt-4o-mini, but supports newer models via Responses API.
    All methods are static - no initialization needed.
    """

    logger = logging.getLogger(__name__)

    # Model-specific cost per 1K tokens (USD) — keep these current with OpenAI pricing.
    # Use *separate* rates for input and output when available.
    COST_PER_1K_TOKENS: Dict[str, Dict[str, float]] = {
        # 2024-era pricing examples; update as needed.
        "gpt-4o-mini": {"input": 0.00015, "output": 0.00060},
        "gpt-4o": {"input": 0.00500, "output": 0.01500},
        "gpt-3.5-turbo": {"input": 0.00050, "output": 0.00150},
        # sensible default fallback if model not listed
        "__default__": {"input": 0.00015, "output": 0.00060},
    }

    @staticmethod
    def classify_candidates(
        candidates: Sequence[EnrichedCandidate],
        model: str = "gpt-4o-mini",
        api_key: Optional[str] = None,
        batch_size: int = 10,
        max_retries: int = 3,
        api_timeout: int = 30,
        temperature: float = 0.0,
        max_tokens: int = 1000,
    ) -> ClassificationResult:
        """Classify all candidate pairs using GPT.

        Args:
            candidates: List of candidate pairs to classify.
            model: OpenAI model name for classification.
            api_key: OpenAI API key (falls back to env var if None).
            batch_size: Number of pairs to process per loop iteration.
            max_retries: Maximum retry attempts for failed API calls.
            api_timeout: API timeout in seconds (applied to both APIs).
            temperature: GPT temperature (0.0 = deterministic).
            max_tokens: Max output tokens (Responses API: max_output_tokens).

        Returns:
            ClassificationResult: classified pairs, costs, and statistics.
        """
        pairs = list(candidates)

        Classifier.logger.info("Starting classification for %d candidates", len(pairs))
        start_time = time.time()

        # Initialize OpenAI client (env var used if api_key is None)
        client = OpenAI(api_key=api_key)

        # Initialize tokenizer for rough input token estimation
        try:
            tokenizer = tiktoken.encoding_for_model(model)
        except Exception:
            tokenizer = tiktoken.get_encoding("cl100k_base")

        # Cost tracking
        costs: Dict[str, Any] = {
            "total_cost": 0.0,
            "api_calls": 0,
            "tokens_used": 0,
            "classification_time": 0.0,
        }

        classified_pairs: List[EnrichedCandidate] = []

        # Iterate in batches (sequentially; adjust if you add concurrency)
        with tqdm(total=len(pairs), desc="Classifying pairs", unit="pair") as pbar:
            for i in range(0, len(pairs), batch_size):
                batch_candidates = pairs[i : i + batch_size]

                for candidate in batch_candidates:
                    try:
                        classified_pair, pair_costs = Classifier._classify_single_pair(
                            pair=candidate,
                            client=client,
                            tokenizer=tokenizer,
                            model=model,
                            api_timeout=api_timeout,
                            max_retries=max_retries,
                            temperature=temperature,
                            max_tokens=max_tokens,
                        )
                        classified_pairs.append(classified_pair)

                        # Update costs
                        costs["api_calls"] += pair_costs["api_calls"]
                        costs["tokens_used"] += pair_costs["tokens_used"]
                        costs["total_cost"] += pair_costs["total_cost"]

                    except Exception as e:
                        Classifier.logger.error(
                            "Failed to classify pair %s-%s: %s",
                            getattr(candidate, "id1", "N/A"),
                            getattr(candidate, "id2", "N/A"),
                            e,
                        )
                        error_pair = candidate.model_copy(
                            update={
                                "duplicate": None,
                                "reason": f"Classification failed: {str(e)}",
                                "sim_level": "sim_search",
                            }
                        )
                        classified_pairs.append(error_pair)

                    pbar.update(1)

        costs["classification_time"] = time.time() - start_time
        Classifier.logger.info(
            "Classification completed in %.2fs", costs["classification_time"]
        )
        Classifier.logger.info("Total cost: $%.4f", costs["total_cost"])

        # Models
        cost_model = ClassificationCosts(**costs)
        stats = Classifier.get_statistics(classified_pairs)

        return ClassificationResult(
            classified_pairs=classified_pairs,
            costs=cost_model,
            statistics=stats,
        )

    @staticmethod
    def _classify_single_pair(
        pair: EnrichedCandidate,
        client: OpenAI,
        tokenizer: tiktoken.Encoding,
        model: str,
        api_timeout: int,
        max_retries: int,
        temperature: float,
        max_tokens: int,
    ) -> Tuple[EnrichedCandidate, Dict[str, Any]]:
        """Classify a single candidate pair."""

        def model_supports_sampling_params(name: str) -> bool:
            """
            Returns True if sampling params like `temperature` should be sent.
            Conservative: disable for reasoning/o* and gpt-5 families on Responses API.
            """
            n = (name or "").lower()
            no_temp_families = ("o1", "o3", "gpt-5")
            return not any(fam in n for fam in no_temp_families)

        prompt = Classifier._create_classification_prompt(pair)

        # Rough input token estimate (SDK usage preferred when available)
        est_input_tokens = len(tokenizer.encode(prompt))
        costs: Dict[str, Any] = {"api_calls": 0, "tokens_used": 0, "total_cost": 0.0}

        # Heuristic: Responses API for 4o/5/omni families, else Chat Completions
        use_responses_api = any(
            k in model.lower() for k in ("gpt-5", "gpt-4o", "o4", "omni")
        )

        last_exc: Optional[Exception] = None
        disable_sampling_forced = (
            False  # turn on if we see an unsupported parameter error
        )

        for attempt in range(max_retries):
            try:
                if use_responses_api:
                    kwargs: Dict[str, Any] = {
                        "model": model,
                        "input": [
                            {
                                "role": "user",
                                "content": [{"type": "input_text", "text": prompt}],
                            }
                        ],
                        "timeout": api_timeout,
                    }
                    # Only include sampling params if supported and not force-disabled
                    if (
                        (not disable_sampling_forced)
                        and model_supports_sampling_params(model)
                        and temperature is not None
                    ):
                        kwargs["temperature"] = temperature
                    if max_tokens is not None:
                        kwargs["max_output_tokens"] = max_tokens

                    resp: ResponsesResponse = client.responses.create(**kwargs)
                    response_text = resp.output_text
                    usage = getattr(resp, "usage", None)

                else:
                    chat_kwargs: Dict[str, Any] = {
                        "model": model,
                        "messages": [{"role": "user", "content": prompt}],
                        "timeout": api_timeout,
                    }
                    # Chat Completions generally accept temperature
                    if temperature is not None:
                        chat_kwargs["temperature"] = temperature
                    if max_tokens is not None:
                        chat_kwargs["max_tokens"] = max_tokens

                    chat: ChatCompletion = client.chat.completions.create(**chat_kwargs)
                    msg: ChatCompletionMessage = chat.choices[0].message
                    response_text = msg.content or ""
                    usage = getattr(chat, "usage", None)

                # Prefer SDK-reported token usage
                input_tokens = est_input_tokens
                output_tokens = 0
                total_tokens = est_input_tokens
                if usage:
                    input_tokens = (
                        getattr(usage, "input_tokens", None)
                        or getattr(usage, "prompt_tokens", None)
                        or est_input_tokens
                    )
                    output_tokens = (
                        getattr(usage, "output_tokens", None)
                        or getattr(usage, "completion_tokens", None)
                        or 0
                    )
                    total_tokens = getattr(usage, "total_tokens", None) or (
                        input_tokens + output_tokens
                    )

                # Costing
                costs["api_calls"] = attempt + 1
                costs["tokens_used"] = total_tokens
                costs["total_cost"] = Classifier._calculate_classification_cost(
                    input_tokens=input_tokens,
                    output_tokens=output_tokens,
                    model=model,
                )

                # Parse & update
                classification_result = Classifier._parse_gpt_response(response_text)
                classified_pair = pair.model_copy(
                    update={
                        "duplicate": classification_result.get("duplicate"),
                        "reason": classification_result.get("reason"),
                        "sim_level": classification_result.get("sim_level"),
                    }
                )
                return classified_pair, costs

            except Exception as e:
                last_exc = e
                err_msg = str(e)
                Classifier.logger.warning(
                    "Classification attempt %d failed: %s", attempt + 1, err_msg
                )

                # If Responses API rejected temperature, retry once without any sampling params
                if use_responses_api and (
                    "Unsupported parameter: 'temperature'" in err_msg
                    or "'temperature' is not supported" in err_msg
                ):
                    if not disable_sampling_forced:
                        disable_sampling_forced = True
                        continue  # immediate retry

                if attempt < max_retries - 1:
                    # Exponential backoff with jitter
                    time.sleep((2**attempt) + 0.1)
                else:
                    break

        assert last_exc is not None
        raise Exception(
            f"Failed to classify pair after {max_retries} attempts: {last_exc}"
        )

    @staticmethod
    def _create_classification_prompt(pair: EnrichedCandidate) -> str:
        """Create GPT prompt for pair classification."""
        if isinstance(pair.found_in, list):
            found_in_str = ", ".join(pair.found_in)
        else:
            found_in_str = pair.found_in or "solution"

        return (
            "You are a classifier that decides if two knowledge base solutions are true duplicates.\n\n"
            f"Solution 1:\n"
            f"- ID: {pair.id1 or 'N/A'}\n"
            f"- Title: {pair.title1}\n"
            f"- Category: {pair.category1}\n"
            f"- Folder: {pair.folder1 or 'N/A'}\n"
            f"- Text: {pair.solution1_text}\n\n"
            f"Solution 2:\n"
            f"- ID: {pair.id2 or 'N/A'}\n"
            f"- Title: {pair.title2}\n"
            f"- Category: {pair.category2}\n"
            f"- Folder: {pair.folder2 or 'N/A'}\n"
            f"- Text: {pair.solution2_text}\n\n"
            f"Candidate context: initial similarity {pair.similarity:.3f}, found in levels: {found_in_str}.\n\n"
            "Decide if these two solutions are duplicates:\n"
            '- If they are duplicates (same info in different words), set "duplicate" to 1 and provide a short "reason".\n'
            '- If they are NOT duplicates, set "duplicate" to 0 and set "reason" to an empty string.\n\n'
            "Return ONLY valid JSON with no extra text, exactly in this format:\n"
            "{\n"
            '  "duplicate": 1 or 0,\n'
            '  "reason": "brief explanation or empty string"\n'
            "}"
        )

    @staticmethod
    def _parse_gpt_response(response_text: str) -> Dict[str, Any]:
        """Parse GPT response into structured format."""
        try:
            text = response_text.strip()

            # Fast path: already pure JSON
            if text.startswith("{") and text.endswith("}"):
                result = json.loads(text)
            else:
                # Extract the first JSON object containing "duplicate"
                m = re.search(r"\{(?:[^{}]|(?R))*\}", text)  # naive balanced braces
                if m:
                    result = json.loads(m.group(0))
                else:
                    # Last-ditch: find minimal object with "duplicate"
                    m2 = re.search(r'\{[^}]*"duplicate"[^}]*\}', text, re.DOTALL)
                    if not m2:
                        raise ValueError("No JSON object found")
                    result = json.loads(m2.group(0))

            duplicate = result.get("duplicate", 0)
            reason = result.get("reason", "")

            # Normalize duplicate to 0/1
            if duplicate not in (0, 1):
                duplicate = (
                    1 if str(duplicate).strip().lower() in {"true", "yes", "1"} else 0
                )

            return {
                "duplicate": int(duplicate),
                "reason": str(reason) if int(duplicate) == 1 else "",
                "sim_level": (
                    "gpt_classification" if int(duplicate) == 1 else "sim_search"
                ),
            }

        except Exception as e:
            Classifier.logger.warning("Failed to parse GPT response: %s", e)
            Classifier.logger.warning("Raw response: %s", response_text)
            return {
                "duplicate": 0,
                "reason": f"Failed to parse response: {str(e)}",
                "sim_level": "sim_search",
            }

    @staticmethod
    def _calculate_classification_cost(
        *, input_tokens: int, output_tokens: int, model: str
    ) -> float:
        """Calculate cost using separate input/output rates when available."""
        rates = Classifier.COST_PER_1K_TOKENS.get(
            model, Classifier.COST_PER_1K_TOKENS["__default__"]
        )
        # print(f"input_tokens: {input_tokens}, output_tokens: {output_tokens}")
        # print(f"rates: {rates}")
        # print(
        #     f"cost: {(input_tokens / 1000.0) * rates['input'] + (output_tokens / 1000.0) * rates['output']}"
        # )
        return (input_tokens / 1000.0) * rates["input"] + (
            output_tokens / 1000.0
        ) * rates["output"]

    @staticmethod
    def save(classified_pairs: Sequence[EnrichedCandidate], output_path: str) -> None:
        """Save classification results to file."""
        output = Path(output_path)
        output.parent.mkdir(parents=True, exist_ok=True)

        serializable = [
            pair.model_dump() if hasattr(pair, "model_dump") else pair
            for pair in classified_pairs
        ]

        output.write_text(json.dumps(serializable, indent=2), encoding="utf-8")
        Classifier.logger.info("Saved classification results to %s", output)

    @staticmethod
    def get_statistics(
        classified_pairs: Sequence[EnrichedCandidate],
    ) -> ClassificationStatistics:
        """Get statistics about the classification results."""
        total_pairs = len(classified_pairs)
        duplicates_found = sum(
            1 for pair in classified_pairs if getattr(pair, "duplicate", 0) == 1
        )
        duplicate_rate = (duplicates_found / total_pairs) if total_pairs > 0 else 0.0

        return ClassificationStatistics(
            total_pairs=total_pairs,
            duplicates_found=duplicates_found,
            duplicate_rate=duplicate_rate,
        )
