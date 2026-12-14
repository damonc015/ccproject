// API entry point on AWS Lambda: Lambda Web Adapter starts this HTTP server and forwards API Gateway requests (D-32).
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { SQSClient } from '@aws-sdk/client-sqs';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { createApp } from './app.js';
import { cognitoAuth } from './auth/cognito.js';
import { sqsNotifier } from './access/sqs.js';
import { readAwsConfig } from './aws-config.js';
import { DynamoStore } from './storage/dynamo-store.js';

const config = readAwsConfig();
const store = new DynamoStore({
  db: DynamoDBDocumentClient.from(new DynamoDBClient({})),
  s3: new S3Client({}),
  tables: config.tables,
  bucket: config.bucket,
});
const verifier = CognitoJwtVerifier.create({ userPoolId: config.userPoolId, clientId: config.clientId, tokenUse: 'id' });

createApp({
  store,
  authenticate: cognitoAuth({ verifier, store }),
  frontendOrigins: config.frontendOrigins,
  onAccessChanged: sqsNotifier(new SQSClient({}), config.accessChangeQueueUrl),
}).listen(config.port, '127.0.0.1', () => console.log(`API listening on ${config.port} (AWS)`));
