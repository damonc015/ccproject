import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AuthStack } from '../lib/auth-stack';
import { DataStack } from '../lib/data-stack';
import { ApiStack } from '../lib/api-stack';
import { BaseStack } from '../lib/base-stack';
import { ExecStack } from '../lib/exec-stack';
import { CollabStack } from '../lib/collab-stack';

// Console-only alarms (no notification actions): one per failure the system can hide.
const app = new cdk.App({ context: { 'aws:cdk:bundling-stacks': [] } });
const env = { account: '111111111111', region: 'us-east-1' };
const auth = new AuthStack(app, 'AuthStack', { env });
const data = new DataStack(app, 'DataStack', { env });
const api = new ApiStack(app, 'ApiStack', { env, auth, data, frontendOrigins: ['x'] });
const base = new BaseStack(app, 'BaseStack', { env });
const exec = new ExecStack(app, 'ExecStack', { env, vpc: base.vpc, taskSecurityGroup: base.taskSecurityGroup, runStatus: data.runStatus });
const collab = new CollabStack(app, 'CollabStack', { env, vpc: base.vpc, auth, data, runQueue: exec.runQueue });

const alarms = (stack: cdk.Stack) => Object.values(Template.fromStack(stack).findResources('AWS::CloudWatch::Alarm')).map((a) => a.Properties);
const named = (stack: cdk.Stack, name: string) => {
  const found = alarms(stack).filter((a) => a.AlarmName === name);
  assert.equal(found.length, 1, name);
  return found[0];
};

test('a dead-letter queue that receives anything raises an alarm: runs and access changes', () => {
  for (const [stack, name] of [[exec, 'CollabCode-RunFailures'], [data, 'CollabCode-AccessChangeFailures']] as const) {
    const alarm = named(stack, name);
    assert.equal(alarm.MetricName, 'ApproximateNumberOfMessagesVisible');
    assert.equal(alarm.Threshold, 0);
    assert.equal(alarm.ComparisonOperator, 'GreaterThanThreshold');
  }
});

test('collaboration server save failures are counted from its logs and alarmed', () => {
  Template.fromStack(collab).hasResourceProperties('AWS::Logs::MetricFilter', {
    FilterPattern: '"save failed"',
    MetricTransformations: [Match.objectLike({ MetricNamespace: 'CollabCode', MetricName: 'CollabSaveFailures', MetricValue: '1' })],
  });
  const alarm = named(collab, 'CollabCode-SaveFailures');
  assert.equal(alarm.Namespace, 'CollabCode');
  assert.equal(alarm.MetricName, 'CollabSaveFailures');
  assert.equal(alarm.ComparisonOperator, 'GreaterThanOrEqualToThreshold');
  assert.equal(alarm.Threshold, 1);
});

test('API server errors (5xx) raise an alarm', () => {
  const alarm = named(api, 'CollabCode-ApiServerErrors');
  assert.equal(alarm.Namespace, 'AWS/ApiGateway');
  assert.equal(alarm.MetricName, '5xx');
});

test('the existing purge alarm is named like the others, and no alarm notifies anyone (console only)', () => {
  named(api, 'CollabCode-PurgeFailures');
  for (const stack of [data, api, exec, collab]) {
    for (const alarm of alarms(stack)) {
      assert.equal(alarm.AlarmActions, undefined, alarm.AlarmName);
      assert.equal(alarm.TreatMissingData, 'notBreaching', alarm.AlarmName);
    }
  }
});
