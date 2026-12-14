"""Runs runner.py as the container does (LOCAL_ONLY=1 prints the result instead of writing DynamoDB).
Needs python3 and node on PATH: `python3 -m unittest sandbox/test_runner.py`, or inside the image."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

RUNNER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "runner.py")


def run(code, language=None, timeout="10", extra_env=None):
    env = {"PATH": os.environ.get("PATH", ""), "LOCAL_ONLY": "1", "CODE": code, "TIMEOUT_SEC": timeout, **(extra_env or {})}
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


# Stand-in for boto3 in AWS mode (LOCAL_ONLY=0): the item comes from FAKE_ITEM, writes go to FAKE_OUT.
FAKE_BOTO3 = """
import json, os
class _Table:
    def get_item(self, **kwargs):
        with open(os.environ["FAKE_OUT"], "a") as out:
            out.write(json.dumps({"get_item": kwargs}) + "\\n")
        item = json.loads(os.environ["FAKE_ITEM"])
        return {"Item": item} if item is not None else {}
    def update_item(self, **kwargs):
        with open(os.environ["FAKE_OUT"], "a") as out:
            out.write(json.dumps({"update_item": kwargs}, default=str) + "\\n")
class _Resource:
    def Table(self, name):
        assert name == "RunStatus"
        return _Table()
def resource(name):
    return _Resource()
"""


def run_aws(item, extra_env=None):
    fake_dir = tempfile.mkdtemp()
    with open(os.path.join(fake_dir, "boto3.py"), "w") as module:
        module.write(FAKE_BOTO3)
    os.makedirs(os.path.join(fake_dir, "botocore"))
    open(os.path.join(fake_dir, "botocore", "__init__.py"), "w").close()
    with open(os.path.join(fake_dir, "botocore", "exceptions.py"), "w") as module:
        module.write("class ClientError(Exception):\n    response = {}\n")
    out_path = os.path.join(fake_dir, "calls.jsonl")
    env = {"PATH": os.environ.get("PATH", ""), "PYTHONPATH": fake_dir, "LOCAL_ONLY": "0", "JOB_ID": "j1",
           "TABLE_NAME": "RunStatus", "LANGUAGE": "python", "TIMEOUT_SEC": "5",
           "FAKE_ITEM": json.dumps(item), "FAKE_OUT": out_path, **(extra_env or {})}
    done = subprocess.run([sys.executable, RUNNER], env=env, capture_output=True, text=True, timeout=30)
    with open(out_path) as calls:
        return json.loads(done.stdout.strip().splitlines()[-1]), [json.loads(line) for line in calls]


class RunnerAwsTest(unittest.TestCase):
    """D-34: in AWS the code and stdin come from the RunStatus item, never from the 8 KB ECS override."""

    def test_reads_code_and_stdin_from_the_item(self):
        result, calls = run_aws({"jobId": "j1", "code": "print(input().upper())", "stdin": "hello"},
                                {"CODE": "print('from env')"})
        self.assertEqual(result["stdout"], "HELLO\n")
        self.assertEqual(calls[0], {"get_item": {"Key": {"jobId": "j1"}, "ConsistentRead": True}})
        self.assertEqual(calls[-1]["update_item"]["ExpressionAttributeValues"][":status"], "completed")

    def test_missing_item_fails_without_running(self):
        result, calls = run_aws(None)
        self.assertEqual(result["error"], "DISPATCH_FAILED")
        self.assertEqual(calls[-1]["update_item"]["ExpressionAttributeValues"][":error"], "DISPATCH_FAILED")

    def test_code_over_the_limit_fails_without_running(self):
        result, _ = run_aws({"jobId": "j1", "code": "print(1)\n" * 8001})
        self.assertEqual(result["error"], "CODE_TOO_LARGE")
        self.assertEqual(result["stdout"], "")

    def test_code_at_the_new_limit_runs(self):
        code = "x = 1\n" * 10000 + "print('ok')"
        self.assertLessEqual(len(code), 64000)
        result, _ = run_aws({"jobId": "j1", "code": code})
        self.assertEqual(result["stdout"], "ok\n")


@unittest.skipUnless(os.path.exists("/proc/self/environ") and os.getuid() == 0,
                     "needs root in a Linux container; see sandbox/README.md")
class RunnerPrivilegeTest(unittest.TestCase):
    """G-15: the program must not reach the runner's AWS credential address."""

    def test_program_runs_unprivileged_and_cannot_read_the_runner_environment(self):
        code = (
            "import os\n"
            "leaked = []\n"
            "for pid in (os.getppid(), 1):\n"
            "    try:\n"
            "        leaked.append('SECRET-PATH' in open(f'/proc/{pid}/environ').read())\n"
            "    except OSError:\n"
            "        leaked.append(False)\n"
            "print(os.getuid() != 0, any(leaked), 'SECRET-PATH' in str(dict(os.environ)))\n"
        )
        result = run(code, extra_env={"AWS_CONTAINER_CREDENTIALS_RELATIVE_URI": "/v2/credentials/SECRET-PATH"})
        self.assertEqual(result["stdout"], "True False False\n", result)

    def test_program_still_runs_normally_as_the_sandbox_user(self):
        result = run("open('out.txt', 'w').write('x'); print(open('out.txt').read())")
        self.assertEqual(result["stdout"], "x\n", result)


if __name__ == "__main__":
    unittest.main()
