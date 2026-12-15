import * as path from "path";
import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as sqs from "aws-cdk-lib/aws-sqs";
import { Construct } from "constructs";
import type { AuthStack } from "./auth-stack";
import type { DataStack } from "./data-stack";

interface CollabStackProps extends cdk.StackProps {
  vpc: ec2.IVpc;
  auth: AuthStack;
  data: DataStack;
  runQueue: sqs.IQueue;
}

const PORT = 1234;

/**
 * The collaboration server (Hocuspocus) on Fargate behind an internal ALB, reached only through CloudFront's
 * VPC origin (D-36). One task, replaced stop-first, so two servers never save the same document.
 */
export class CollabStack extends cdk.Stack {
  readonly loadBalancer: elbv2.ApplicationLoadBalancer;

  constructor(scope: Construct, id: string, props: CollabStackProps) {
    super(scope, id, props);
    const { vpc, auth, data } = props;

    const albSecurityGroup = new ec2.SecurityGroup(this, "AlbSecurityGroup", {
      vpc,
      description: "Collaboration ALB: CloudFront origin-facing traffic only",
      allowAllOutbound: false,
    });
    const cloudFront = ec2.PrefixList.fromLookup(this, "CloudFrontOriginFacing", {
      prefixListName: "com.amazonaws.global.cloudfront.origin-facing",
    });
    albSecurityGroup.addIngressRule(ec2.Peer.prefixList(cloudFront.prefixListId), ec2.Port.tcp(80), "CloudFront VPC origin");

    this.loadBalancer = new elbv2.ApplicationLoadBalancer(this, "Alb", {
      vpc,
      internetFacing: false,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroup: albSecurityGroup,
    });

    // Public subnet with a public IP (no NAT): the task reaches SQS and Cognito's signing keys directly
    // (P2-18); inbound is limited to the ALB.
    const taskSecurityGroup = new ec2.SecurityGroup(this, "TaskSecurityGroup", {
      vpc,
      description: "Collaboration task: inbound from the ALB only",
    });
    taskSecurityGroup.addIngressRule(albSecurityGroup, ec2.Port.tcp(PORT), "ALB");
    albSecurityGroup.addEgressRule(taskSecurityGroup, ec2.Port.tcp(PORT), "Collaboration task");

    const taskDefinition = new ecs.FargateTaskDefinition(this, "Task", {
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    const logGroup = new logs.LogGroup(this, "Logs", { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: cdk.RemovalPolicy.DESTROY });
    taskDefinition.addContainer("collab", {
      image: ecs.ContainerImage.fromDockerImageAsset(new ecrAssets.DockerImageAsset(this, "Image", {
        directory: path.join(__dirname, "../../collab-server"),
        file: "Dockerfile.prod",
        platform: ecrAssets.Platform.LINUX_ARM64,
        exclude: ["node_modules", "dist", ".data"],
      })),
      portMappings: [{ containerPort: PORT }],
      logging: ecs.LogDrivers.awsLogs({
        streamPrefix: "collab",
        logGroup,
      }),
      environment: {
        BACKEND: "aws",
        COGNITO_USER_POOL_ID: auth.userPool.userPoolId,
        COGNITO_CLIENT_ID: auth.userPoolClient.userPoolClientId,
        DOCUMENTS_TABLE: data.documents.tableName,
        MEMBERS_TABLE: data.members.tableName,
        VERSIONS_TABLE: data.versions.tableName,
        RUN_STATUS_TABLE: data.runStatus.tableName,
        DOCUMENTS_BUCKET: data.documentsBucket.bucketName,
        RUN_QUEUE_URL: props.runQueue.queueUrl,
        ACCESS_CHANGE_QUEUE_URL: data.accessChangeQueue.queueUrl,
      },
    });

    const role = taskDefinition.taskRole;
    data.members.grantReadData(role);
    data.documents.grantReadWriteData(role);
    data.versions.grantReadWriteData(role);
    data.runStatus.grantReadWriteData(role);
    props.runQueue.grantSendMessages(role);
    data.accessChangeQueue.grantConsumeMessages(role);
    // State, text and version files under documents/<id>/ only (checklist item 8).
    role.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      resources: [data.documentsBucket.arnForObjects("documents/*")],
    }));
    role.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ["s3:ListBucket"],
      resources: [data.documentsBucket.bucketArn],
      conditions: { StringLike: { "s3:prefix": "documents/*" } },
    }));

    const service = new ecs.FargateService(this, "Service", {
      cluster: new ecs.Cluster(this, "Cluster", { vpc }),
      taskDefinition,
      desiredCount: 1,
      minHealthyPercent: 0,
      maxHealthyPercent: 100,
      assignPublicIp: true,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroups: [taskSecurityGroup],
      circuitBreaker: { rollback: true },
    });

    // Console-only alarm: the server logs "save failed for <id>" whenever a save to S3 fails.
    const saveFailures = new logs.MetricFilter(this, "SaveFailuresFilter", {
      logGroup,
      filterPattern: logs.FilterPattern.literal('"save failed"'),
      metricNamespace: "CollabCode",
      metricName: "CollabSaveFailures",
      metricValue: "1",
    });
    saveFailures.metric({ statistic: "Sum", period: cdk.Duration.minutes(1) }).createAlarm(this, "SaveFailuresAlarm", {
      alarmName: "CollabCode-SaveFailures",
      alarmDescription: "The collaboration server failed to save a document to S3. Editors see Save failed; Hocuspocus retries on the next change.",
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    this.loadBalancer.addListener("Http", { port: 80, open: false }).addTargets("Collab", {
      port: PORT,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [service],
      healthCheck: { path: "/health", healthyHttpCodes: "200" },
      deregistrationDelay: cdk.Duration.seconds(10),
    });
  }
}
