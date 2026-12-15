# Sandbox

One container image with Python 3.12 and Node 22. `runner.py` runs a single program for at most 10
seconds and records its output, exit code and status.

## Run locally

Locally the app does not execute code (Run returns a fixed result). To try the runner directly, with
Python 3.12 and Node on your PATH:

```bash
LOCAL_ONLY=1 LANGUAGE=python CODE='print("hi")' python3 sandbox/runner.py
python3 -m unittest sandbox/test_runner.py
```

Two tests check that programs run as the unprivileged `sandbox` user; they need root in a Linux container
(build the image, then run `python -m unittest` in it with `-u 0`).

## On AWS

The collaboration server writes a `RunStatus` record (with the code) and sends the job ID to the
`RunQueue`. An ECS service keeps four containers from this image already started. Each waits for one
message, marks the job `running`, reads the code from the record, runs it in a private subnet with no
internet access, writes the result, deletes the message and exits; ECS starts a fresh container in its
place, so no two runs share a container and a Run takes about 2 seconds. The program runs as the
unprivileged `sandbox` user. Code is limited to 64,000 characters. Infrastructure:
`infra/lib/exec-stack.ts` (queue, warm pool, task) and
`infra/lib/base-stack.ts` (network and private endpoints).
