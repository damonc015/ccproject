#!/usr/bin/env bash
# Pipeline deploy (D-47): updates the app's stacks that already exist in the account and never creates the
# compute stacks someone destroyed to save money. The pipeline's own stack is updated by hand.
set -euo pipefail
existing=" $(aws cloudformation list-stacks \
  --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE UPDATE_ROLLBACK_COMPLETE \
  --query 'StackSummaries[].StackName' --output text | tr '\t' ' ') "
targets=()
for stack in AuthStack DataStack ApiStack BaseStack ExecStack CollabStack EdgeStack; do
  if [[ "$existing" == *" $stack "* ]]; then targets+=("$stack"); fi
done
if [[ ${#targets[@]} -eq 0 ]]; then
  echo "No app stacks exist; nothing to deploy." && exit 0
fi
echo "Deploying existing stacks: ${targets[*]}"
npx cdk deploy "${targets[@]}" --exclusively --require-approval never
