# Node's binary is copied from the official image so one sandbox runs Python and JavaScript.
FROM node:22-slim AS node

FROM python:3.12-slim

COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN pip install --no-cache-dir boto3 \
 && useradd --create-home sandbox \
 && node --version
COPY runner.py /opt/runner.py

USER sandbox
WORKDIR /tmp
ENTRYPOINT ["python", "/opt/runner.py"]
