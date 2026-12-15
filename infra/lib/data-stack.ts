import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";

const S = dynamodb.AttributeType.STRING;

/**
 * Durable application data (D-39 contract in schemas/SCHEMAS.md). Everything here is kept when the stack is
 * deleted and costs almost nothing idle, so compute stacks can be destroyed between sessions without data loss.
 */
export class DataStack extends cdk.Stack {
  readonly users: dynamodb.Table;
  readonly documents: dynamodb.Table;
  readonly members: dynamodb.Table;
  readonly versions: dynamodb.Table;
  readonly commentThreads: dynamodb.Table;
  readonly runStatus: dynamodb.Table;
  readonly accessRequests: dynamodb.Table;
  readonly documentsBucket: s3.Bucket;
  readonly accessChangeQueue: sqs.Queue;

  constructor(scope: Construct, id: string, props: cdk.StackProps) {
    super(scope, id, props);

    const table = (name: string, partitionKey: string, sortKey?: string, extra: Partial<dynamodb.TableProps> = {}) =>
      new dynamodb.Table(this, name, {
        partitionKey: { name: partitionKey, type: S },
        ...(sortKey ? { sortKey: { name: sortKey, type: S } } : {}),
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        ...extra,
      });

    this.users = table("Users", "userId");
    this.users.addGlobalSecondaryIndex({ indexName: "email-index", partitionKey: { name: "email", type: S } });

    // KEYS_ONLY stream: a REMOVE triggers the purge Lambda (LF5, D-33).
    this.documents = table("Documents", "documentId", undefined, { stream: dynamodb.StreamViewType.KEYS_ONLY });

    this.members = table("Members", "documentId", "userId");
    this.members.addGlobalSecondaryIndex({
      indexName: "user-index",
      partitionKey: { name: "userId", type: S },
      sortKey: { name: "documentId", type: S },
    });

    this.versions = table("Versions", "documentId", "versionId");
    this.commentThreads = table("CommentThreads", "documentId", "threadId", { timeToLiveAttribute: "expiresAt" });
    // D-46: requests to join a document from its shared link; pending ones expire after 30 days.
    this.accessRequests = table("AccessRequests", "documentId", "userId", { timeToLiveAttribute: "expiresAt" });

    // Moved from ExecStack so destroying the sandbox stack between sessions keeps run history.
    this.runStatus = table("RunStatus", "jobId", undefined, { tableName: "RunStatus" });
    this.runStatus.addGlobalSecondaryIndex({ indexName: "document-index", partitionKey: { name: "documentId", type: S } });

    this.documentsBucket = new s3.Bucket(this, "DocumentsBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const accessChangeDlq = new sqs.Queue(this, "AccessChangeDLQ", { retentionPeriod: cdk.Duration.days(14) });
    this.accessChangeQueue = new sqs.Queue(this, "AccessChangeQueue", {
      deadLetterQueue: { queue: accessChangeDlq, maxReceiveCount: 5 },
    });

    // Console-only alarm: an access-change event the collaboration server failed to handle 5 times.
    accessChangeDlq.metricApproximateNumberOfMessagesVisible().createAlarm(this, "AccessChangeFailuresAlarm", {
      alarmName: "CollabCode-AccessChangeFailures",
      alarmDescription: "An access-change event reached AccessChangeDLQ. Open sessions may keep an old role until the 5-minute re-check.",
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cdk.CfnOutput(this, "DocumentsBucketName", { value: this.documentsBucket.bucketName });
    new cdk.CfnOutput(this, "AccessChangeQueueUrl", { value: this.accessChangeQueue.queueUrl });
  }
}
