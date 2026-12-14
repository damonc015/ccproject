import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { readAwsConfig } from './aws-config.js';
import { purgeHandler } from './purge.js';
import { DynamoStore } from './storage/dynamo-store.js';

const config = readAwsConfig();
export const handler = purgeHandler(new DynamoStore({
  db: DynamoDBDocumentClient.from(new DynamoDBClient({})),
  s3: new S3Client({}),
  tables: config.tables,
  bucket: config.bucket,
}));
