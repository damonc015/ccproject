import json
import os
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

MAX_TIMEOUT = 10
MAX_OUTPUT = 20000
# Equal to MAX_CODE_LENGTH in collab-server/src/server.ts (D-34).
MAX_CODE = 64000
# The user's program runs as this unprivileged account (G-15).
PROGRAM_USER = "sandbox"

# Interpreted languages only (no compile step): source file name and the command that runs it.
LANGUAGES = {
    "python": ("main.py", [sys.executable]),
    "javascript": ("main.js", ["node"]),
}


def clamp_timeout(raw):
    try:
        value = int(raw)
    except (TypeError, ValueError):
        value = MAX_TIMEOUT
    if value < 1:
        return 1
    if value > MAX_TIMEOUT:
        return MAX_TIMEOUT
    return value


def cut(text):
    if text is None:
        return ""
    if len(text) <= MAX_OUTPUT:
        return text
    return text[:MAX_OUTPUT]


def program_identity(workdir):
    """G-15: the runner starts as root, so it can read the job, then runs the program as PROGRAM_USER.
    Linux does not let one user read another user's /proc/<pid>/environ, which holds the address of the
    container's AWS credentials. Not root (local tests outside a container): run as the current user."""
    if os.getuid() != 0:
        return {}
    import pwd

    account = pwd.getpwnam(PROGRAM_USER)
    os.chown(workdir, account.pw_uid, account.pw_gid)
    return {"user": account.pw_uid, "group": account.pw_gid, "extra_groups": []}


def run_program(code, stdin_data, language, timeout_sec):
    """Runs one program and returns its result record (status, stdout, stderr, exitCode, error)."""
    def failed(error):
        return {"status": "failed", "stdout": "", "stderr": "", "exitCode": 2, "error": error}
    if code is None:
        return failed("DISPATCH_FAILED")
    if len(code) > MAX_CODE:
        return failed("CODE_TOO_LARGE")
    if language not in LANGUAGES:
        return failed("BAD_LANGUAGE")
    file_name, command = LANGUAGES[language]
    workdir = tempfile.mkdtemp()
    source_path = os.path.join(workdir, file_name)
    with open(source_path, "w", encoding="utf-8") as source_file:
        source_file.write(code)

    # Only what an interpreter needs: never AWS settings, credential addresses or the job's own variables.
    child_env = {"PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"), "HOME": workdir, "LANG": "C.UTF-8"}
    try:
        completed = subprocess.run(
            command + [source_path],
            input=stdin_data,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            env=child_env,
            cwd=workdir,
            **program_identity(workdir),
        )
        ok = completed.returncode == 0
        return {
            "status": "completed" if ok else "failed",
            "stdout": cut(completed.stdout),
            "stderr": cut(completed.stderr),
            "exitCode": completed.returncode,
            "error": "" if ok else "NONZERO_EXIT",
        }
    except subprocess.TimeoutExpired as timed_out:
        return {"status": "failed", "stdout": cut(timed_out.stdout), "stderr": cut(timed_out.stderr),
                "exitCode": 124, "error": "TIMEOUT"}


def now():
    return datetime.now(timezone.utc).isoformat()


def update_if(table, job_id, fields, expected_status, client_error):
    """Sets `fields` only while the item's status is `expected_status`; False when it is not."""
    names = {"#s": "status", **{f"#f{i}": name for i, name in enumerate(fields)}}
    values = {":expected": expected_status, **{f":v{i}": value for i, value in enumerate(fields.values())}}
    try:
        table.update_item(
            Key={"jobId": job_id},
            UpdateExpression="SET " + ", ".join(f"#f{i} = :v{i}" for i in range(len(fields))),
            ConditionExpression="#s = :expected",
            ExpressionAttributeNames=names,
            ExpressionAttributeValues=values,
        )
        return True
    except client_error as exc:
        if exc.response.get("Error", {}).get("Code") != "ConditionalCheckFailedException":
            raise
        return False


def receive_one(sqs, queue_url):
    while True:
        messages = sqs.receive_message(
            QueueUrl=queue_url, MaxNumberOfMessages=1, WaitTimeSeconds=20,
            MessageSystemAttributeNames=["ApproximateReceiveCount"],
        ).get("Messages", [])
        if messages:
            return messages[0]


def handle(table, message, client_error):
    """One job: claim it (queued to running), read the code from the item (D-34), run it, record the result."""
    try:
        job = json.loads(message["Body"])
        job_id = job["jobId"] if isinstance(job.get("jobId"), str) else None
    except (ValueError, AttributeError):
        job_id = None
    if not job_id:
        print("dropping malformed run message", file=sys.stderr)
        return
    if not update_if(table, job_id, {"status": "running", "startedAt": now()}, "queued", client_error):
        # Finished or missing: a duplicate delivery. Still running on a redelivery: its container died mid-run.
        if int(message.get("Attributes", {}).get("ApproximateReceiveCount", "1")) > 1:
            update_if(table, job_id, {"status": "failed", "error": "DISPATCH_FAILED", "exitCode": 2, "finishedAt": now()},
                      "running", client_error)
        return
    item = table.get_item(Key={"jobId": job_id}, ConsistentRead=True).get("Item") or {}
    code = item.get("code")
    result = run_program(code if isinstance(code, str) else None, item.get("stdin") or "",
                         item.get("language") or job.get("language"), clamp_timeout(job.get("timeoutSec", MAX_TIMEOUT)))
    print(json.dumps(result))
    update_if(table, job_id, {**result, "finishedAt": now()}, "running", client_error)


def worker():
    """D-45: a warm pool container. Waits for one job, runs it, deletes its message and exits; ECS starts a
    fresh container for the next job, so no two jobs ever share one. A failure before the delete leaves the
    message for SQS to redeliver (and, after 3 tries, the dead-letter queue)."""
    import boto3
    from botocore.exceptions import ClientError

    queue_url = os.environ["QUEUE_URL"]
    sqs = boto3.client("sqs")
    table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    message = receive_one(sqs, queue_url)
    handle(table, message, ClientError)
    sqs.delete_message(QueueUrl=queue_url, ReceiptHandle=message["ReceiptHandle"])


def main():
    if os.environ.get("LOCAL_ONLY", "1") != "1":
        worker()
        return
    timeout_sec = clamp_timeout(os.environ.get("TIMEOUT_SEC", str(MAX_TIMEOUT)))
    result = run_program(os.environ.get("CODE", ""), os.environ.get("STDIN", ""),
                         os.environ.get("LANGUAGE", "python"), timeout_sec)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
