import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from models import EvaluationReport, EvaluationRequest
from pascal_grader import evaluate_pascal_submission
from providers import DeepSeekEvaluationProvider, MockEvaluationProvider

GOOD = {
    "completeness": {"level": "complete", "comment": "Addresses all parts."},
    "correctness": {"level": "correct", "comment": "Valid reasoning."},
    "main_problems": ["No major issues found."],
    "suggestions": ["Show a worked example."],
    "score": 90,
    "grade": "A",
}


def assignment(title="Sorting", answer="sort the list in place"):
    return EvaluationRequest(
        assignment={"title": title, "question": "Explain the algorithm."},
        submission={"student": "Private Name", "answer": answer},
    )


def completion(data):
    return SimpleNamespace(
        choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(data)))],
        usage=SimpleNamespace(prompt_tokens=25, completion_tokens=10),
    )


class GradingQualityTests(unittest.TestCase):
    def test_mock_does_not_apply_linked_list_rubric_to_unrelated_assignments(self):
        for answer in ["sort the list", "prev current next O(n) O(1)"]:
            with self.subTest(answer=answer):
                report = MockEvaluationProvider().evaluate(assignment(answer=answer)).report
                self.assertEqual(report.correctness.level, "uncertain")
                self.assertNotIn("链表", report.correctness.comment)

    def test_mock_keeps_the_reversal_example_but_labels_static_evidence(self):
        for title in ["Reverse a linked list", "反转单链表"]:
            report = MockEvaluationProvider().evaluate(
                assignment(title, "prev current next O(n) O(1)")
            ).report
            self.assertEqual(report.score, 95)
            self.assertIn("静态", report.correctness.comment)

    def test_feedback_rejects_ambiguous_values(self):
        for changes in [
            {"score": True}, {"score": "95"},
            {"correctness": {"level": "correct", "comment": "  "}},
            {"suggestions": ["   "]},
        ]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                EvaluationReport.model_validate({**GOOD, **changes})

    def test_live_retry_omits_identity_and_does_not_echo_untrusted_model_fields(self):
        provider = DeepSeekEvaluationProvider.from_environment()
        provider._api_key = "mock-only"
        provider._client = Mock()
        generate = provider._client.chat.completions.create
        generate.side_effect = [
            completion({**GOOD, "grade": "private-invalid-output"}),
            completion(GOOD),
        ]
        result = provider.evaluate(assignment())
        self.assertEqual(result.attempts, 2)
        self.assertEqual(result.usage.total_tokens, 70)
        for call in generate.call_args_list:
            prompt = call.kwargs["messages"][1]["content"]
            self.assertNotIn("Private Name", prompt)
            self.assertNotIn("private-invalid-output", prompt)
            self.assertIn("sort the list in place", prompt)

    def test_model_grade_disagrees_with_score_triggers_one_correction(self):
        provider = DeepSeekEvaluationProvider.from_environment()
        provider._api_key = "mock-only"
        provider._client = Mock()
        provider._client.chat.completions.create.side_effect = [
            completion({**GOOD, "grade": "B"}),
            completion(GOOD),
        ]
        result = provider.evaluate(assignment())
        self.assertEqual((result.report.score, result.report.grade, result.attempts), (90, "A", 2))

    def test_pascal_grade_uses_same_rounded_score_as_the_public_report(self):
        with patch("pascal_grader.run_pascal_tests", return_value=(19, [20], None)), patch(
            "pascal_grader.score_report", return_value=(42, {})
        ):
            report, evidence = evaluate_pascal_submission(assignment("Pascal Triangle"))
        self.assertEqual(evidence["suggested_total"], 89.5)
        self.assertEqual((report.score, report.grade), (90, "A"))
