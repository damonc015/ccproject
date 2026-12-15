# Node's binary is copied from the official image so one sandbox runs Python and JavaScript.
FROM public.ecr.aws/docker/library/node:22-slim AS node

FROM public.ecr.aws/docker/library/python:3.12-slim

COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN pip install --no-cache-dir boto3 \
 && useradd --create-home sandbox \
 && node --version
COPY runner.py /opt/runner.py

# The runner stays root so it can read the job, then runs each program as the unprivileged
# `sandbox` user, which cannot read the runner's environment (and its AWS credential address).
WORKDIR /tmp
ENTRYPOINT ["python", "/opt/runner.py"]
