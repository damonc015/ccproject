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


# Stand-ins for boto3 and botocore in AWS mode (LOCAL_ONLY=0): queue and table live in the FAKE_STATE file.
FAKE_BOTO3 = """
import json, os
from botocore.exceptions import ClientError
PATH = os.environ["FAKE_STATE"]
def _load():
    with open(PATH) as f: return json.load(f)
def _save(state):
    with open(PATH, "w") as f: json.dump(state, f, default=str)
class _Table:
    def get_item(self, Key, ConsistentRead=False):
        state = _load(); state["calls"].append(["get_item", Key["jobId"], ConsistentRead]); _save(state)
        item = state["items"].get(Key["jobId"])
        return {"Item": item} if item else {}
    def update_item(self, Key, UpdateExpression, ExpressionAttributeValues, ConditionExpression,
                    ExpressionAttributeNames=None):
        state = _load(); names = ExpressionAttributeNames or {}
        item = state["items"].get(Key["jobId"])
        name, value = [part.strip() for part in ConditionExpression.split("=")]
        if item is None or item.get(names.get(name, name)) != ExpressionAttributeValues[value]:
            raise ClientError({"Error": {"Code": "ConditionalCheckFailedException"}}, "UpdateItem")
        for assignment in UpdateExpression.replace("SET ", "", 1).split(","):
            field, value = [part.strip() for part in assignment.split("=")]
            item[names.get(field, field)] = ExpressionAttributeValues[value]
        _save(state)
class _Resource:
    def Table(self, name):
        assert name == "RunStatus"
        return _Table()
class _Sqs:
    def receive_message(self, QueueUrl, **kwargs):
        assert QueueUrl == "https://sqs.example/RunQueue" and kwargs["MaxNumberOfMessages"] == 1
        state = _load(); messages = state["messages"][:1]; state["messages"] = state["messages"][1:]
        state["calls"].append(["receive", kwargs.get("WaitTimeSeconds")]); _save(state)
        return {"Messages": messages}
    def delete_message(self, QueueUrl, ReceiptHandle):
        state = _load(); state["deleted"].append(ReceiptHandle); _save(state)
def resource(name):
    return _Resource()
def client(name):
    assert name == "sqs"
    return _Sqs()
"""

FAKE_BOTOCORE = """
class ClientError(Exception):
    def __init__(self, response, operation_name=""):
        super().__init__(operation_name)
        self.response = response
"""


def message(job_id, receipt="r1", count=1, **body):
    return {"Body": json.dumps({"jobId": job_id, **body}) if job_id else "not json", "ReceiptHandle": receipt,
            "Attributes": {"ApproximateReceiveCount": str(count)}}


def run_worker(items, messages, extra_env=None):
    """Runs runner.py as a warm-pool worker against the fakes; returns the final queue and table state."""
    fake_dir = tempfile.mkdtemp()
    with open(os.path.join(fake_dir, "boto3.py"), "w") as module:
        module.write(FAKE_BOTO3)
    os.makedirs(os.path.join(fake_dir, "botocore"))
    open(os.path.join(fake_dir, "botocore", "__init__.py"), "w").close()
    with open(os.path.join(fake_dir, "botocore", "exceptions.py"), "w") as module:
        module.write(FAKE_BOTOCORE)
    state_path = os.path.join(fake_dir, "state.json")
    with open(state_path, "w") as f:
        json.dump({"items": items, "messages": messages, "deleted": [], "calls": []}, f)
    env = {"PATH": os.environ.get("PATH", ""), "PYTHONPATH": fake_dir, "LOCAL_ONLY": "0", "TABLE_NAME": "RunStatus",
           "QUEUE_URL": "https://sqs.example/RunQueue", "FAKE_STATE": state_path, **(extra_env or {})}
    done = subprocess.run([sys.executable, RUNNER], env=env, capture_output=True, text=True, timeout=30)
    with open(state_path) as f:
        return json.load(f), done


def queued(code, language="python", **extra):
    return {"jobId": "j1", "status": "queued", "language": language, "code": code, "createdAt": "t0", **extra}


class RunnerWorkerTest(unittest.TestCase):
    """D-45: a warm container takes one job from the queue, runs it, records it and exits.
    D-34: the code and stdin come from the RunStatus item, never from the message or the environment."""

    def test_takes_one_job_reads_the_code_from_the_item_and_records_the_result(self):
        state, done = run_worker({"j1": queued("print(input().upper())", stdin="hello")},
                                 [message("j1", language="python")], {"CODE": "print('from env')"})
        item = state["items"]["j1"]
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual((item["status"], item["stdout"], item["exitCode"], item["error"]), ("completed", "HELLO\n", 0, ""))
        self.assertTrue(item["startedAt"] and item["finishedAt"])
        self.assertIn(["get_item", "j1", True], state["calls"])
        self.assertEqual(state["calls"][0], ["receive", 20])
        self.assertEqual(state["deleted"], ["r1"])

    def test_exits_after_one_job_leaving_the_next_for_a_fresh_container(self):
        state, _ = run_worker({"j1": queued("print(1)"), "j2": queued("print(2)")},
                              [message("j1"), message("j2", receipt="r2")])
        self.assertEqual(state["items"]["j1"]["status"], "completed")
        self.assertEqual(state["items"]["j2"]["status"], "queued")
        self.assertEqual(len(state["messages"]), 1)

    def test_a_duplicate_delivery_of_a_finished_job_is_dropped_without_running(self):
        done_item = queued("print('again')", status="completed", stdout="first\n")
        state, _ = run_worker({"j1": done_item}, [message("j1")])
        self.assertEqual(state["items"]["j1"], done_item)
        self.assertEqual(state["deleted"], ["r1"])

    def test_a_redelivered_job_stuck_running_is_failed(self):
        state, _ = run_worker({"j1": queued("print(1)", status="running")}, [message("j1", count=2)])
        item = state["items"]["j1"]
        self.assertEqual((item["status"], item["error"]), ("failed", "DISPATCH_FAILED"))
        self.assertEqual(state["deleted"], ["r1"])

    def test_a_job_without_code_fails_with_dispatch_failed(self):
        state, _ = run_worker({"j1": queued(None)}, [message("j1")])
        self.assertEqual(state["items"]["j1"]["error"], "DISPATCH_FAILED")

    def test_a_message_for_a_missing_item_or_a_malformed_message_is_dropped(self):
        state, done = run_worker({}, [message("j-missing")])
        self.assertEqual((done.returncode, state["deleted"]), (0, ["r1"]))
        state, done = run_worker({}, [message(None)])
        self.assertEqual((done.returncode, state["deleted"]), (0, ["r1"]))

    def test_code_over_the_limit_and_unknown_languages_fail_without_running(self):
        state, _ = run_worker({"j1": queued("print(1)\n" * 8001)}, [message("j1")])
        self.assertEqual((state["items"]["j1"]["error"], state["items"]["j1"]["stdout"]), ("CODE_TOO_LARGE", ""))
        state, _ = run_worker({"j1": queued("puts 1", language="ruby")}, [message("j1")])
        self.assertEqual(state["items"]["j1"]["error"], "BAD_LANGUAGE")

    def test_code_at_the_limit_runs_and_the_message_timeout_is_clamped(self):
        code = "x = 1\n" * 10000 + "print('ok')"
        self.assertLessEqual(len(code), 64000)
        state, _ = run_worker({"j1": queued(code)}, [message("j1")])
        self.assertEqual(state["items"]["j1"]["stdout"], "ok\n")
        state, _ = run_worker({"j1": queued("while True: pass")}, [message("j1", timeoutSec=1)])
        self.assertEqual((state["items"]["j1"]["error"], state["items"]["j1"]["exitCode"]), ("TIMEOUT", 124))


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
