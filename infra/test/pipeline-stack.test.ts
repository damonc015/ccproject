import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { PipelineStack } from '../lib/pipeline-stack';

const t = Template.fromStack(new PipelineStack(new cdk.App(), 'PipelineStack', { env: { account: '111111111111', region: 'us-east-1' } }));

test('D-47: a GitHub connection, and a pipeline triggered by pushes to main', () => {
  t.hasResourceProperties('AWS::CodeConnections::Connection', { ProviderType: 'GitHub' });
  const [pipeline] = Object.values(t.findResources('AWS::CodePipeline::Pipeline'));
  const source = pipeline.Properties.Stages[0].Actions[0];
  assert.equal(source.ActionTypeId.Provider, 'CodeStarSourceConnection');
  assert.equal(source.Configuration.FullRepositoryId, 'damonc015/ccproject');
  assert.equal(source.Configuration.BranchName, 'main');
  assert.equal(pipeline.Properties.PipelineType, 'V2');
});

test('one ARM build with Docker runs the unit tests, then deploys only existing stacks', () => {
  t.hasResourceProperties('AWS::CodeBuild::Project', {
    Environment: Match.objectLike({ Type: 'ARM_CONTAINER', PrivilegedMode: true }),
  });
  const [project] = Object.values(t.findResources('AWS::CodeBuild::Project'));
  const spec = project.Properties.Source.BuildSpec as string;
  for (const step of ['cd backend', 'npm run test:dynamo', 'cd collab-server', 'cd infra', 'test_runner.py', 'deploy-existing.sh']) {
    assert.ok(spec.includes(step), step);
  }
  assert.ok(spec.indexOf('test_runner.py') < spec.indexOf('deploy-existing.sh'), 'tests before deploy');
});

test('the build may assume the CDK bootstrap roles and list stacks, nothing broader', () => {
  const policy = JSON.stringify(t.findResources('AWS::IAM::Policy'));
  assert.match(policy, /cdk-hnb659fds-\*/);
  assert.match(policy, /cloudformation:ListStacks/);
  assert.doesNotMatch(policy, /"Action":"\*"/);
});

test('the deploy script never deploys the pipeline itself or a stack that does not exist', () => {
  const script = readFileSync(join(__dirname, '../scripts/deploy-existing.sh'), 'utf8');
  assert.match(script, /list-stacks/);
  assert.match(script, /--exclusively/);
  assert.doesNotMatch(script, /PipelineStack/);
  assert.doesNotMatch(script, /--all/);
});
