import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { DataStack } from '../lib/data-stack';

const template = Template.fromStack(new DataStack(new cdk.App(), 'DataStack', {}));

const table = (keys: Array<[string, 'HASH' | 'RANGE']>, extra: Record<string, unknown> = {}) =>
  template.hasResource('AWS::DynamoDB::Table', {
    DeletionPolicy: 'Retain',
    Properties: Match.objectLike({
      BillingMode: 'PAY_PER_REQUEST',
      KeySchema: keys.map(([AttributeName, KeyType]) => ({ AttributeName, KeyType })),
      ...extra,
    }),
  });

test('D-39: every application table, keyed by the shared contract, kept on stack deletion', () => {
  template.resourceCountIs('AWS::DynamoDB::Table', 7);
  table([['userId', 'HASH']], {
    GlobalSecondaryIndexes: [Match.objectLike({ IndexName: 'email-index', KeySchema: [{ AttributeName: 'email', KeyType: 'HASH' }] })],
  });
  table([['documentId', 'HASH']], { StreamSpecification: { StreamViewType: 'KEYS_ONLY' } });
  table([['documentId', 'HASH'], ['userId', 'RANGE']], {
    GlobalSecondaryIndexes: [Match.objectLike({
      IndexName: 'user-index',
      KeySchema: [{ AttributeName: 'userId', KeyType: 'HASH' }, { AttributeName: 'documentId', KeyType: 'RANGE' }],
    })],
  });
  table([['documentId', 'HASH'], ['versionId', 'RANGE']]);
  table([['documentId', 'HASH'], ['threadId', 'RANGE']], { TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true } });
});

test('D-46: access requests per document and person, expiring by TTL', () => {
  table([['documentId', 'HASH'], ['userId', 'RANGE']], { TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true } });
});

test('RunStatus lives here (not in ExecStack) with the document-index for the purge', () => {
  table([['jobId', 'HASH']], {
    TableName: 'RunStatus',
    GlobalSecondaryIndexes: [Match.objectLike({ IndexName: 'document-index', KeySchema: [{ AttributeName: 'documentId', KeyType: 'HASH' }] })],
  });
});

test('the documents bucket is private, TLS-only and kept on stack deletion', () => {
  template.hasResource('AWS::S3::Bucket', {
    DeletionPolicy: 'Retain',
    Properties: Match.objectLike({
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
    }),
  });
  template.hasResourceProperties('AWS::S3::BucketPolicy', {
    PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } })]) },
  });
});

test('D-30: one access-change queue with a dead-letter queue', () => {
  template.resourceCountIs('AWS::SQS::Queue', 2);
  template.hasResourceProperties('AWS::SQS::Queue', {
    RedrivePolicy: Match.objectLike({ maxReceiveCount: 5 }),
  });
  assert.ok(Object.keys(template.findOutputs('*')).includes('AccessChangeQueueUrl'));
});
