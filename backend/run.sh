#!/bin/sh
# Lambda Web Adapter start-up command (handler "run.sh"): serves the API on port 8080.
exec node dist/lambda.js
