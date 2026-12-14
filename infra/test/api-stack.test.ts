import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AuthStack } from '../lib/auth-stack';
import { DataStack } from '../lib/data-stack';
import { ApiStack } from '../lib/api-stack';

// Skip asset bundling (Docker) in unit tests.
const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
const env = { account: '111111111111', region: 'us-east-1' };
const auth = new AuthStack(app, 'AuthStack', { env });
const data = new DataStack(app, 'DataStack', { env });
const api = new ApiStack(app, 'ApiStack', { env, auth, data, frontendOrigins: ['http://localhost:5180'] });
const template = Template.fromStack(api);

const functions = template.findResources('AWS::Lambda::Function');
const fn = (name: string) => {
  const entry = Object.entries(functions).find(([, r]) => r.Properties.FunctionName === name);
  assert.ok(entry, `${name} exists`);
  return { id: entry[0], props: entry[1].Properties };
};

test('D-32: LF1 to LF3 are one Express bundle behind Lambda Web Adapter, on Node 24 arm64', () => {
  for (const name of ['LF1Documents', 'LF2Versions', 'LF3RunStatus']) {
    const { props } = fn(name);
    assert.equal(props.Runtime, 'nodejs24.x', name);
    assert.deepEqual(props.Architectures, ['arm64'], name);
    assert.equal(props.Handler, 'run.sh', name);
    assert.equal(props.Environment.Variables.AWS_LAMBDA_EXEC_WRAPPER, '/opt/bootstrap', name);
    assert.equal(props.Environment.Variables.AWS_LWA_READINESS_CHECK_PATH, '/health', name);
    assert.equal(props.Environment.Variables.FRONTEND_ORIGINS, 'http://localhost:5180', name);
    for (const key of ['USERS_TABLE', 'DOCUMENTS_TABLE', 'MEMBERS_TABLE', 'VERSIONS_TABLE', 'COMMENT_THREADS_TABLE',
      'RUN_STATUS_TABLE', 'ACCESS_REQUESTS_TABLE', 'DOCUMENTS_BUCKET', 'ACCESS_CHANGE_QUEUE_URL', 'COGNITO_USER_POOL_ID', 'COGNITO_CLIENT_ID']) {
      assert.ok(props.Environment.Variables[key], `${name} ${key}`);
    }
    assert.equal(props.Environment.Variables.ENABLE_COLLAB_STUB, undefined, name);
    assert.match(JSON.stringify(props.Layers), /LambdaAdapterLayerArm64:30/, name);
  }
});

test('HTTP API routes versions to LF2, run status to LF3 and everything else to LF1', () => {
  const routes = template.findResources('AWS::ApiGatewayV2::Route');
  const integrations = template.findResources('AWS::ApiGatewayV2::Integration');
  const target = (routeKey: string) => {
    const route = Object.values(routes).find((r) => r.Properties.RouteKey === routeKey);
    assert.ok(route, routeKey);
    const integrationId = route.Properties.Target['Fn::Join'][1][1].Ref;
    return JSON.stringify(integrations[integrationId].Properties.IntegrationUri);
  };
  assert.match(target('$default'), new RegExp(fn('LF1Documents').id));
  assert.match(target('GET /documents/{documentId}/versions'), new RegExp(fn('LF2Versions').id));
  assert.match(target('GET /documents/{documentId}/versions/{versionId}/content'), new RegExp(fn('LF2Versions').id));
  assert.match(target('GET /documents/{documentId}/runs/{jobId}'), new RegExp(fn('LF3RunStatus').id));
  assert.ok(Object.keys(template.findOutputs('ApiUrl')).length);
});

test('least privilege: only LF1 may send access changes or delete stored files', () => {
  const policies = Object.values(template.findResources('AWS::IAM::Policy'));
  const policyOf = (name: string) => JSON.stringify(policies.filter((p) =>
    JSON.stringify(p.Properties.Roles).includes(`${fn(name).id.replace(/[0-9A-F]{8}$/, '')}`)));
  assert.match(policyOf('LF1Documents'), /sqs:SendMessage/);
  assert.match(policyOf('LF1Documents'), /s3:DeleteObject/);
  for (const name of ['LF2Versions', 'LF3RunStatus']) {
    assert.doesNotMatch(policyOf(name), /sqs:SendMessage/, name);
    assert.doesNotMatch(policyOf(name), /s3:DeleteObject/, name);
  }
});

test('D-33: LF5 purges from the Documents stream, with retries, an on-failure queue and an alarm', () => {
  const { props } = fn('LF5Purge');
  assert.equal(props.Handler, 'dist/purge-lambda.handler');
  template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
    FunctionName: { Ref: fn('LF5Purge').id },
    StartingPosition: 'LATEST',
    MaximumRetryAttempts: Match.anyValue(),
    DestinationConfig: { OnFailure: { Destination: Match.anyValue() } },
  });
  template.hasResourceProperties('AWS::CloudWatch::Alarm', {
    MetricName: 'ApproximateNumberOfMessagesVisible',
    Threshold: 0,
    ComparisonOperator: 'GreaterThanThreshold',
  });
});
