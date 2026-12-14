import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { BaseStack } from '../lib/base-stack';
import { DataStack } from '../lib/data-stack';
import { ExecStack } from '../lib/exec-stack';

const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
const env = { account: '111111111111', region: 'us-east-1' };
const data = new DataStack(app, 'DataStack', { env });
const base = new BaseStack(app, 'BaseStack', { env });
const exec = new ExecStack(app, 'ExecStack', { env, vpc: base.vpc, taskSecurityGroup: base.taskSecurityGroup, runStatus: data.runStatus });
const t = Template.fromStack(exec);

test('D-45: a warm pool of sandbox containers takes jobs from the queue; no dispatcher Lambda', () => {
  t.resourceCountIs('AWS::Lambda::Function', 0);
  t.hasResourceProperties('AWS::ECS::Service', {
    DesiredCount: 2,
    LaunchType: 'FARGATE',
    NetworkConfiguration: { AwsvpcConfiguration: Match.objectLike({ AssignPublicIp: 'DISABLED' }) },
  });
  const [task] = Object.values(t.findResources('AWS::ECS::TaskDefinition'));
  const vars = Object.fromEntries(task.Properties.ContainerDefinitions[0].Environment.map((v: any) => [v.Name, v.Value]));
  assert.equal(vars.LOCAL_ONLY, '0');
  assert.ok(vars.QUEUE_URL && vars.TABLE_NAME);
  assert.equal(task.Properties.ContainerDefinitions[0].User, undefined, 'runner starts as root (G-15)');
});

test('the sandbox role may receive and delete run messages and read and update RunStatus, nothing else', () => {
  const policy = JSON.stringify(t.findResources('AWS::IAM::Policy'));
  for (const action of ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'dynamodb:GetItem', 'dynamodb:UpdateItem']) {
    assert.match(policy, new RegExp(action), action);
  }
  for (const action of ['sqs:SendMessage', 'ecs:RunTask', 'dynamodb:DeleteItem', 's3:']) {
    assert.doesNotMatch(policy, new RegExp(action), action);
  }
  t.hasResourceProperties('AWS::SQS::Queue', { RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }) });
});

test('the private sandbox subnets reach SQS through an interface endpoint', () => {
  Template.fromStack(base).hasResourceProperties('AWS::EC2::VPCEndpoint', {
    ServiceName: 'com.amazonaws.us-east-1.sqs',
    VpcEndpointType: 'Interface',
    PrivateDnsEnabled: true,
  });
});
