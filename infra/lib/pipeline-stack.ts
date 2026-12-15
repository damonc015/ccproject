import * as cdk from "aws-cdk-lib";
import * as codebuild from "aws-cdk-lib/aws-codebuild";
import * as codeconnections from "aws-cdk-lib/aws-codeconnections";
import * as codepipeline from "aws-cdk-lib/aws-codepipeline";
import * as actions from "aws-cdk-lib/aws-codepipeline-actions";
import * as iam from "aws-cdk-lib/aws-iam";
import { Construct } from "constructs";

const REPO = { owner: "damonc015", repo: "ccproject", branch: "main" };

/**
 * CI/CD (D-47): every push to main runs the unit tests, then deploys the stacks that exist. One CodeBuild
 * project on ARM (the Lambdas and containers are ARM, so images build natively) with Docker for the image
 * builds and DynamoDB Local. After the first deploy, the GitHub connection must be approved once in the
 * console (Developer Tools > Connections > Update pending connection).
 */
export class PipelineStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: cdk.StackProps) {
    super(scope, id, props);

    const connection = new codeconnections.CfnConnection(this, "GitHub", {
      connectionName: "collabcode-github",
      providerType: "GitHub",
    });

    const inDir = (dir: string, ...commands: string[]) => `(cd ${dir} && ${commands.join(" && ")})`;
    const project = new codebuild.PipelineProject(this, "TestAndDeploy", {
      projectName: "CollabCodeTestAndDeploy",
      environment: {
        buildImage: codebuild.LinuxArmBuildImage.AMAZON_LINUX_2023_STANDARD_3_0,
        computeType: codebuild.ComputeType.LARGE,
        privileged: true, // Docker: image builds, asset bundling, DynamoDB Local
      },
      timeout: cdk.Duration.minutes(60),
      buildSpec: codebuild.BuildSpec.fromObject({
        version: "0.2",
        phases: {
          install: {
            "runtime-versions": { nodejs: 22, python: 3.12 },
            commands: ["n 24 > /dev/null", "node --version"],
          },
          pre_build: {
            commands: [
              inDir("backend", "npm ci", "npm test"),
              "docker run -d --rm -p 127.0.0.1:8765:8000 --name ddb public.ecr.aws/aws-dynamodb-local/aws-dynamodb-local:latest -jar DynamoDBLocal.jar -inMemory",
              "sleep 3",
              inDir("backend", "npm run test:dynamo"),
              "docker stop ddb",
              inDir("collab-server", "npm ci", "npm test"),
              inDir("infra", "npm ci", "npm test"),
              "docker build -q -t sandbox-test sandbox",
              "docker run --rm -u 0 -v \"$PWD/sandbox:/src:ro\" -w /tmp --entrypoint python sandbox-test -m unittest discover -s /src -p test_runner.py",
            ],
          },
          build: {
            commands: [inDir("infra", "bash scripts/deploy-existing.sh")],
          },
        },
      }),
    });
    // cdk deploy works through the bootstrap roles (deploy, file and image publishing, lookups).
    project.addToRolePolicy(new iam.PolicyStatement({
      actions: ["sts:AssumeRole"],
      resources: [`arn:aws:iam::${this.account}:role/cdk-hnb659fds-*`],
    }));
    project.addToRolePolicy(new iam.PolicyStatement({
      actions: ["cloudformation:ListStacks", "cloudformation:DescribeStacks"],
      resources: ["*"],
    }));

    const source = new codepipeline.Artifact("Source");
    new codepipeline.Pipeline(this, "Pipeline", {
      pipelineName: "CollabCode",
      pipelineType: codepipeline.PipelineType.V2,
      crossAccountKeys: false, // one account: no KMS key ($1/month) for the artifact bucket
      stages: [
        {
          stageName: "Source",
          actions: [new actions.CodeStarConnectionsSourceAction({
            actionName: "GitHub",
            ...REPO,
            connectionArn: connection.attrConnectionArn,
            output: source,
            triggerOnPush: true,
          })],
        },
        {
          stageName: "TestAndDeploy",
          actions: [new actions.CodeBuildAction({ actionName: "TestAndDeploy", project, input: source })],
        },
      ],
    });

    new cdk.CfnOutput(this, "ConnectionArn", { value: connection.attrConnectionArn });
  }
}
