import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AuthStack } from '../lib/auth-stack';
import { DataStack } from '../lib/data-stack';
import { ApiStack } from '../lib/api-stack';
import { BaseStack } from '../lib/base-stack';
import { ExecStack } from '../lib/exec-stack';
import { CollabStack } from '../lib/collab-stack';
import { EdgeStack } from '../lib/edge-stack';

const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
const env = { account: '111111111111', region: 'us-east-1' };
const auth = new AuthStack(app, 'AuthStack', { env });
const data = new DataStack(app, 'DataStack', { env });
const api = new ApiStack(app, 'ApiStack', { env, auth, data, frontendOrigins: ['http://localhost:5180'] });
const base = new BaseStack(app, 'BaseStack', { env });
const exec = new ExecStack(app, 'ExecStack', { env, vpc: base.vpc, taskSecurityGroup: base.taskSecurityGroup, runStatus: data.runStatus });
const collab = new CollabStack(app, 'CollabStack', { env, vpc: base.vpc, auth, data, runQueue: exec.runQueue });
const edge = new EdgeStack(app, 'EdgeStack', { env, api, collab });
const c = Template.fromStack(collab);
const e = Template.fromStack(edge);

test('D-36: the collaboration server sits behind an internal ALB that only CloudFront reaches', () => {
  c.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', { Scheme: 'internal' });
  const ingress = Object.values(c.findResources('AWS::EC2::SecurityGroupIngress')).map((r) => r.Properties);
  const albIngress = ingress.filter((r) => JSON.stringify(r.GroupId).includes('AlbSecurityGroup'));
  assert.deepEqual(albIngress.map((r) => [r.FromPort, r.ToPort, Boolean(r.SourcePrefixListId)]), [[80, 80, true]]);
  c.hasResourceProperties('AWS::EC2::SecurityGroup', { GroupDescription: Match.stringLikeRegexp('ALB'), SecurityGroupIngress: Match.absent() });
  c.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', { Port: 1234, HealthCheckPath: '/health' });
});

test('one task, stop-first deploys, production image, AWS backend and no demo tools', () => {
  c.hasResourceProperties('AWS::ECS::Service', {
    DesiredCount: 1,
    DeploymentConfiguration: Match.objectLike({ MinimumHealthyPercent: 0, MaximumPercent: 100 }),
    NetworkConfiguration: { AwsvpcConfiguration: Match.objectLike({ AssignPublicIp: 'ENABLED' }) },
  });
  const [task] = Object.values(c.findResources('AWS::ECS::TaskDefinition'));
  assert.equal(task.Properties.RuntimePlatform.CpuArchitecture, 'ARM64');
  const vars = Object.fromEntries(task.Properties.ContainerDefinitions[0].Environment.map((v: any) => [v.Name, v.Value]));
  assert.equal(vars.BACKEND, 'aws');
  for (const key of ['COGNITO_USER_POOL_ID', 'COGNITO_CLIENT_ID', 'DOCUMENTS_TABLE', 'MEMBERS_TABLE', 'VERSIONS_TABLE',
    'RUN_STATUS_TABLE', 'DOCUMENTS_BUCKET', 'RUN_QUEUE_URL', 'ACCESS_CHANGE_QUEUE_URL']) {
    assert.ok(vars[key], key);
  }
  for (const forbidden of ['DEMO_TOOLS', 'COLLAB_NOTIFY_SECRET', 'API_BASE_URL']) assert.equal(vars[forbidden], undefined, forbidden);
  const assembly = app.synth();
  assert.match(readFileSync(join(assembly.directory, 'CollabStack.assets.json'), 'utf8'), /"dockerFile":\s*"Dockerfile\.prod"/);
});

test('the collaboration task may consume access changes and send runs', () => {
  const policy = JSON.stringify(c.findResources('AWS::IAM::Policy'));
  for (const action of ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:SendMessage', 's3:PutObject', 's3:DeleteObject', 'dynamodb:GetItem']) {
    assert.match(policy, new RegExp(action), action);
  }
});

test('CloudFront serves the site, /documents* from the API and /ws* from the VPC origin, all uncached for dynamic paths', () => {
  const [dist] = Object.values(e.findResources('AWS::CloudFront::Distribution'));
  const config = dist.Properties.DistributionConfig;
  const behaviors = Object.fromEntries(config.CacheBehaviors.map((b: any) => [b.PathPattern, b]));
  assert.deepEqual(Object.keys(behaviors).sort(), ['/documents*', '/ws*']);
  const disabled = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad'; // Managed-CachingDisabled
  assert.equal(behaviors['/documents*'].CachePolicyId, disabled);
  assert.equal(behaviors['/ws*'].CachePolicyId, disabled);
  const origin = (b: any) => config.Origins.find((o: any) => o.Id === b.TargetOriginId);
  assert.ok(origin(behaviors['/ws*']).VpcOriginConfig, 'ws goes through a VPC origin');
  assert.match(JSON.stringify(origin(behaviors['/documents*']).DomainName), /ApiStack:.*HttpApi.*ApiEndpoint/);
  assert.equal(config.CustomErrorResponses, undefined, 'no SPA error rewrite: it would turn API 404s into 200s');
  assert.ok(config.DefaultCacheBehavior.FunctionAssociations?.length, 'SPA routes rewritten by a CloudFront function');
  assert.equal(config.ViewerCertificate, undefined, 'default *.cloudfront.net certificate (no domain, D-36)');
});

test('the site bucket is private and the built frontend is deployed with same-host API and WebSocket paths', () => {
  e.hasResourceProperties('AWS::S3::Bucket', {
    PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
  });
  e.resourceCountIs('Custom::CDKBucketDeployment', 1);
  assert.ok(Object.keys(e.findOutputs('SiteUrl')).length);
});
