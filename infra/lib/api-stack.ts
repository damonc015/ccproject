import * as path from "path";
import * as cdk from "aws-cdk-lib";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { DynamoEventSource, SqsDlq } from "aws-cdk-lib/aws-lambda-event-sources";
import * as logs from "aws-cdk-lib/aws-logs";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import type { AuthStack } from "./auth-stack";
import type { DataStack } from "./data-stack";

interface ApiStackProps extends cdk.StackProps {
  auth: AuthStack;
  data: DataStack;
  /** Browser origins allowed by CORS (the CloudFront domain once the edge stack exists). */
  frontendOrigins: string[];
}

/** Lambda Web Adapter 1.1.0 for arm64 (public layer published by AWS). */
const WEB_ADAPTER_LAYER = "LambdaAdapterLayerArm64:30";

/**
 * The REST API (D-32): one Express bundle (backend/) deployed as LF1 documents, sharing and comments; LF2 versions;
 * LF3 run status, routed by path through an HTTP API. LF5 purges a deleted document's items (D-33).
 */
export class ApiStack extends cdk.Stack {
  readonly httpApi: apigwv2.HttpApi;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    const { data, auth } = props;

    // Built in the Lambda build image: compile TypeScript, keep production dependencies only.
    const code = lambda.Code.fromAsset(path.join(__dirname, "../../backend"), {
      exclude: ["node_modules", "dist", ".data", "tests", "*.sqlite*"],
      bundling: {
        image: lambda.Runtime.NODEJS_24_X.bundlingImage,
        command: ["bash", "-c", [
          "cp -R /asset-input/. /tmp/build && cd /tmp/build",
          "npm ci --cache /tmp/.npm --no-audit --no-fund",
          "npm run build && npm prune --omit=dev --cache /tmp/.npm",
          "cp -R dist node_modules package.json run.sh /asset-output/",
        ].join(" && ")],
      },
    });

    const environment = {
      USERS_TABLE: data.users.tableName,
      DOCUMENTS_TABLE: data.documents.tableName,
      MEMBERS_TABLE: data.members.tableName,
      VERSIONS_TABLE: data.versions.tableName,
      COMMENT_THREADS_TABLE: data.commentThreads.tableName,
      RUN_STATUS_TABLE: data.runStatus.tableName,
      ACCESS_REQUESTS_TABLE: data.accessRequests.tableName,
      DOCUMENTS_BUCKET: data.documentsBucket.bucketName,
      ACCESS_CHANGE_QUEUE_URL: data.accessChangeQueue.queueUrl,
      COGNITO_USER_POOL_ID: auth.userPool.userPoolId,
      COGNITO_CLIENT_ID: auth.userPoolClient.userPoolClientId,
      FRONTEND_ORIGINS: props.frontendOrigins.join(","),
      NODE_ENV: "production",
    };
    const webAdapter = lambda.LayerVersion.fromLayerVersionArn(this, "WebAdapter",
      `arn:aws:lambda:${this.region}:753240598075:layer:${WEB_ADAPTER_LAYER}`);

    const fn = (id: string, functionName: string, extra: Partial<lambda.FunctionProps> & { handler: string }) => {
      const f = new lambda.Function(this, id, {
        functionName,
        runtime: lambda.Runtime.NODEJS_24_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 512,
        timeout: cdk.Duration.seconds(15),
        code,
        environment,
        logGroup: new logs.LogGroup(this, `${id}Logs`, {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        ...extra,
      });
      return f;
    };
    const apiFunction = (id: string, functionName: string) => {
      const f = fn(id, functionName, { handler: "run.sh", layers: [webAdapter] });
      f.addEnvironment("AWS_LAMBDA_EXEC_WRAPPER", "/opt/bootstrap");
      f.addEnvironment("AWS_LWA_READINESS_CHECK_PATH", "/health");
      // Every request authenticates: read the caller, create their row on first use (D-37), check the role.
      data.users.grantReadWriteData(f);
      data.documents.grantReadData(f);
      data.members.grantReadData(f);
      return f;
    };

    const lf1 = apiFunction("LF1", "LF1Documents");
    data.documents.grantReadWriteData(lf1);
    data.members.grantReadWriteData(lf1);
    data.commentThreads.grantReadWriteData(lf1);
    data.accessRequests.grantReadWriteData(lf1);
    data.versions.grantReadData(lf1);
    data.accessChangeQueue.grantSendMessages(lf1);
    // D-31: delete the document's S3 prefix after the database commit.
    lf1.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:ListBucket"],
      resources: [data.documentsBucket.bucketArn],
      conditions: { StringLike: { "s3:prefix": "documents/*" } },
    }));
    lf1.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:DeleteObject"],
      resources: [data.documentsBucket.arnForObjects("documents/*")],
    }));

    const lf2 = apiFunction("LF2", "LF2Versions");
    data.versions.grantReadData(lf2);
    data.documentsBucket.grantRead(lf2, "documents/*");

    const lf3 = apiFunction("LF3", "LF3RunStatus");
    data.runStatus.grantReadData(lf3);

    const httpApi = this.httpApi = new apigwv2.HttpApi(this, "HttpApi", {
      apiName: "CollabCodeApi",
      // CORS is answered by Express (one list of origins); preflights reach LF1 through $default.
      defaultIntegration: new HttpLambdaIntegration("LF1Integration", lf1),
    });
    const lf2Integration = new HttpLambdaIntegration("LF2Integration", lf2);
    for (const routePath of ["/documents/{documentId}/versions", "/documents/{documentId}/versions/{versionId}/content"]) {
      httpApi.addRoutes({ path: routePath, methods: [apigwv2.HttpMethod.GET], integration: lf2Integration });
    }
    httpApi.addRoutes({
      path: "/documents/{documentId}/runs/{jobId}",
      methods: [apigwv2.HttpMethod.GET],
      integration: new HttpLambdaIntegration("LF3Integration", lf3),
    });

    // LF5 (D-33): purge versions, runs and threads after the document item is deleted.
    const lf5 = fn("LF5", "LF5Purge", { handler: "dist/purge-lambda.handler", timeout: cdk.Duration.minutes(2) });
    data.versions.grantReadWriteData(lf5);
    data.commentThreads.grantReadWriteData(lf5);
    data.runStatus.grantReadWriteData(lf5);
    data.accessRequests.grantReadWriteData(lf5);
    const purgeFailures = new sqs.Queue(this, "PurgeDLQ", { retentionPeriod: cdk.Duration.days(14) });
    lf5.addEventSource(new DynamoEventSource(data.documents, {
      startingPosition: lambda.StartingPosition.LATEST,
      batchSize: 10,
      retryAttempts: 5,
      bisectBatchOnError: true,
      onFailure: new SqsDlq(purgeFailures),
      filters: [lambda.FilterCriteria.filter({ eventName: lambda.FilterRule.isEqual("REMOVE") })],
    }));
    purgeFailures.metricApproximateNumberOfMessagesVisible().createAlarm(this, "PurgeFailuresAlarm", {
      alarmName: "CollabCode-PurgeFailures",
      alarmDescription: "A deleted document's versions, runs or comments could not be purged (LF5). Inspect PurgeDLQ.",
      threshold: 0,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    // Console-only alarm: any 5xx answer (an unhandled error in a function, or a function that failed).
    httpApi.metricServerError({ statistic: "Sum", period: cdk.Duration.minutes(5) }).createAlarm(this, "ApiServerErrorsAlarm", {
      alarmName: "CollabCode-ApiServerErrors",
      alarmDescription: "The API answered with a server error (5xx). Check the LF1 to LF3 logs.",
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cdk.CfnOutput(this, "ApiUrl", { value: httpApi.apiEndpoint });
  }
}
