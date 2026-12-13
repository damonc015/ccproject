"""Runs runner.py as the container does (LOCAL_ONLY=1 prints the result instead of writing DynamoDB).
Needs python3 and node on PATH: `python3 -m unittest sandbox/test_runner.py`, or inside the image."""
import json
import os
import subprocess
import sys
import unittest

RUNNER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "runner.py")


def run(code, language=None, timeout="10"):
    env = {"PATH": os.environ.get("PATH", ""), "LOCAL_ONLY": "1", "CODE": code, "TIMEOUT_SEC": timeout}
    if language is not None:
        env["LANGUAGE"] = language
    done = subprocess.run([sys.executable, RUNNER], env=env, capture_output=True, text=True, timeout=30)
    return json.loads(done.stdout.strip().splitlines()[-1])


class RunnerTest(unittest.TestCase):
    def test_python_runs_by_default(self):
        result = run("print('hi from python')")
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["stdout"], "hi from python\n")

    def test_javascript_runs_with_node(self):
        result = run("console.log('hi from', 'node')", "javascript")
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["stdout"], "hi from node\n")

    def test_javascript_errors_fail_with_stderr(self):
        result = run("throw new Error('boom')", "javascript")
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["error"], "NONZERO_EXIT")
        self.assertIn("Error: boom", result["stderr"])  # Node's format, not a Python syntax error

    def test_javascript_timeout(self):
        result = run("while (true) {}", "javascript", timeout="1")
        self.assertEqual(result["error"], "TIMEOUT")

    def test_unknown_language_is_rejected_without_running(self):
        result = run("print('should not run')", "ruby")
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["error"], "BAD_LANGUAGE")
        self.assertEqual(result["stdout"], "")


if __name__ == "__main__":
    unittest.main()
