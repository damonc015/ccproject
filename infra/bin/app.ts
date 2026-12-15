#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { AuthStack } from "../lib/auth-stack";
import { BaseStack } from "../lib/base-stack";
import { DataStack } from "../lib/data-stack";
import { ApiStack } from "../lib/api-stack";
import { ExecStack } from "../lib/exec-stack";
import { CollabStack } from "../lib/collab-stack";
import { EdgeStack } from "../lib/edge-stack";
import { PipelineStack } from "../lib/pipeline-stack";

const app = new cdk.App();
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION,
};

const auth = new AuthStack(app, "AuthStack", { env });
const data = new DataStack(app, "DataStack", { env });
// Browser origins for CORS: `-c frontendOrigins=https://<distribution>.cloudfront.net,...` once the edge stack exists.
const frontendOrigins = String(app.node.tryGetContext("frontendOrigins") ?? "https://d2ig6nkcm9ss05.cloudfront.net,http://localhost:5180,http://127.0.0.1:5180")
  .split(",").map((origin) => origin.trim()).filter(Boolean);
const api = new ApiStack(app, "ApiStack", { env, auth, data, frontendOrigins });

const base = new BaseStack(app, "BaseStack", { env });
const exec = new ExecStack(app, "ExecStack", {
  env,
  vpc: base.vpc,
  taskSecurityGroup: base.taskSecurityGroup,
  runStatus: data.runStatus,
});

// Compute that costs money while running: destroy with `npx cdk destroy EdgeStack CollabStack ExecStack BaseStack`.
const collab = new CollabStack(app, "CollabStack", { env, vpc: base.vpc, auth, data, runQueue: exec.runQueue });
new EdgeStack(app, "EdgeStack", { env, api, collab });

// CI/CD (D-47): deployed by hand; it then deploys the stacks above on every push to main.
new PipelineStack(app, "PipelineStack", { env });
