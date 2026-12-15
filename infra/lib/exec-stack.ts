import * as path from "path";
import * as cdk from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as logs from "aws-cdk-lib/aws-logs";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";

interface ExecStackProps extends cdk.StackProps {
  vpc: ec2.IVpc;
  taskSecurityGroup: ec2.ISecurityGroup;
  /** RunStatus lives in DataStack, so destroying this stack keeps run history. */
  runStatus: dynamodb.ITable;
}

export class ExecStack extends cdk.Stack {
  /** The collaboration server sends run messages here. */
  readonly runQueue: sqs.Queue;

  constructor(scope: Construct, id: string, props: ExecStackProps) {
    super(scope, id, props);

    const table = props.runStatus;

    const deadLetterQueue = new sqs.Queue(this, "RunQueueDLQ", {
      queueName: "RunQueueDLQ",
    });
    const queue = this.runQueue = new sqs.Queue(this, "RunQueue", {
      queueName: "RunQueue",
      visibilityTimeout: cdk.Duration.seconds(180),
      deadLetterQueue: { queue: deadLetterQueue, maxReceiveCount: 3 },
    });

    new ecr.Repository(this, "SandboxPythonRepo", {
      repositoryName: "sandbox-python",
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      emptyOnDelete: true,
    });
    const image = new ecrAssets.DockerImageAsset(this, "SandboxImage", {
      directory: path.join(__dirname, "../../sandbox"),
      platform: ecrAssets.Platform.LINUX_ARM64,
    });

    const cluster = new ecs.Cluster(this, "SandboxCluster", {
      vpc: props.vpc,
      clusterName: "SandboxCluster",
    });
    const logGroup = new logs.LogGroup(this, "SandboxLogs", {
      logGroupName: "/ecs/SandboxPython",
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const taskDefinition = new ecs.FargateTaskDefinition(this, "SandboxPython", {
      family: "SandboxPython",
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
    });
    taskDefinition.addContainer("sandbox", {
      containerName: "sandbox",
      image: ecs.ContainerImage.fromDockerImageAsset(image),
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: "sandbox" }),
      environment: {
        TABLE_NAME: table.tableName,
        QUEUE_URL: queue.queueUrl,
        LOCAL_ONLY: "0",
      },
    });

    table.grant(taskDefinition.taskRole, "dynamodb:GetItem", "dynamodb:UpdateItem");

    // D-45: a warm pool. Each container waits for one job on the queue, runs it and exits; ECS keeps
    // `desiredCount` containers waiting, so a Run skips the container start but never shares a container.
    queue.grantConsumeMessages(taskDefinition.taskRole);
    new ecs.FargateService(this, "SandboxPool", {
      cluster,
      taskDefinition,
      // 4 runs per ~45 s refill without waiting (measured); about $7/month per container while up.
      desiredCount: 4,
      assignPublicIp: false,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [props.taskSecurityGroup],
      minHealthyPercent: 0,
      maxHealthyPercent: 200,
    });

    // Console-only alarm: a job that failed three deliveries (a container died or the item was unreadable).
    deadLetterQueue.metricApproximateNumberOfMessagesVisible().createAlarm(this, "RunFailuresAlarm", {
      alarmName: "CollabCode-RunFailures",
      alarmDescription: "A run job reached RunQueueDLQ after 3 failed deliveries. Inspect the queue and the sandbox logs.",
      threshold: 0,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cdk.CfnOutput(this, "QueueUrl", { value: queue.queueUrl });
    new cdk.CfnOutput(this, "RunStatusTableName", { value: table.tableName });
  }
}