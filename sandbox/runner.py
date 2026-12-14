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


def record(result):
    print(json.dumps(result))
    if os.environ.get("LOCAL_ONLY", "1") == "1":
        return
    table_name = os.environ.get("TABLE_NAME", "")
    job_id = os.environ.get("JOB_ID", "")
    if not table_name or not job_id:
        return

    import boto3
    from botocore.exceptions import ClientError

    table = boto3.resource("dynamodb").Table(table_name)
    try:
        table.update_item(
            Key={"jobId": job_id},
            UpdateExpression=(
                "SET #s = :status, stdout = :out, stderr = :err, "
                "exitCode = :code, #error = :error, finishedAt = :now"
            ),
            ConditionExpression="attribute_not_exists(#s) OR #s = :running",
            ExpressionAttributeNames={"#s": "status", "#error": "error"},
            ExpressionAttributeValues={
                ":status": result["status"],
                ":out": result["stdout"],
                ":err": result["stderr"],
                ":code": result["exitCode"],
                ":error": result["error"],
                ":running": "running",
                ":now": datetime.now(timezone.utc).isoformat(),
            },
        )
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code")
        if code != "ConditionalCheckFailedException":
            raise


def load_job():
    """Code and stdin. In AWS they come from the RunStatus item (D-34: ECS overrides are capped at 8 KB);
    LOCAL_ONLY tests pass them as CODE and STDIN. Returns (None, "") when the item has no code."""
    if os.environ.get("LOCAL_ONLY", "1") == "1":
        return os.environ.get("CODE", ""), os.environ.get("STDIN", "")
    import boto3

    table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    item = table.get_item(Key={"jobId": os.environ["JOB_ID"]}, ConsistentRead=True).get("Item") or {}
    code = item.get("code")
    return (code if isinstance(code, str) else None), item.get("stdin") or ""


def main():
    code, stdin_data = load_job()
    if code is None:
        record({"status": "failed", "stdout": "", "stderr": "", "exitCode": 2, "error": "DISPATCH_FAILED"})
        return
    if len(code) > MAX_CODE:
        record({"status": "failed", "stdout": "", "stderr": "", "exitCode": 2, "error": "CODE_TOO_LARGE"})
        return
    timeout_sec = clamp_timeout(os.environ.get("TIMEOUT_SEC", str(MAX_TIMEOUT)))
    language = os.environ.get("LANGUAGE", "python")
    if language not in LANGUAGES:
        # LF4 already rejects these; fail loudly rather than guess an interpreter.
        record({"status": "failed", "stdout": "", "stderr": "", "exitCode": 2, "error": "BAD_LANGUAGE"})
        return
    file_name, command = LANGUAGES[language]
    source_path = os.path.join(tempfile.mkdtemp(), file_name)

    with open(source_path, "w", encoding="utf-8") as source_file:
        source_file.write(code)

    child_env = os.environ.copy()
    for key in (
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_SESSION_TOKEN",
        "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    ):
        child_env.pop(key, None)

    try:
        completed = subprocess.run(
            command + [source_path],
            input=stdin_data,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            env=child_env,
        )
        status = "completed" if completed.returncode == 0 else "failed"
        result = {
            "status": status,
            "stdout": cut(completed.stdout),
            "stderr": cut(completed.stderr),
            "exitCode": completed.returncode,
            "error": "" if completed.returncode == 0 else "NONZERO_EXIT",
        }
    except subprocess.TimeoutExpired as timed_out:
        result = {
            "status": "failed",
            "stdout": cut(timed_out.stdout),
            "stderr": cut(timed_out.stderr),
            "exitCode": 124,
            "error": "TIMEOUT",
        }

    record(result)


if __name__ == "__main__":
    main()