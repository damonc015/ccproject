const REQUIRED = [
  'USERS_TABLE', 'DOCUMENTS_TABLE', 'MEMBERS_TABLE', 'VERSIONS_TABLE', 'COMMENT_THREADS_TABLE', 'RUN_STATUS_TABLE', 'ACCESS_REQUESTS_TABLE',
  'DOCUMENTS_BUCKET', 'ACCESS_CHANGE_QUEUE_URL', 'COGNITO_USER_POOL_ID', 'COGNITO_CLIENT_ID', 'FRONTEND_ORIGINS',
] as const;

/** Settings for the API on Lambda (set by CDK). Fails at start-up when one is missing. */
export function readAwsConfig(env: NodeJS.ProcessEnv = process.env) {
  for (const name of REQUIRED) if (!env[name]) throw new Error(`${name} is required in AWS.`);
  if (env.ENABLE_COLLAB_STUB) throw new Error('ENABLE_COLLAB_STUB must never be set in AWS.');
  const get = (name: (typeof REQUIRED)[number]) => env[name]!;
  return {
    // Lambda Web Adapter forwards requests to this port (its default, AWS_LWA_PORT).
    port: Number(env.PORT ?? 8080),
    tables: {
      users: get('USERS_TABLE'), documents: get('DOCUMENTS_TABLE'), members: get('MEMBERS_TABLE'),
      versions: get('VERSIONS_TABLE'), commentThreads: get('COMMENT_THREADS_TABLE'), runs: get('RUN_STATUS_TABLE'),
      accessRequests: get('ACCESS_REQUESTS_TABLE'),
    },
    bucket: get('DOCUMENTS_BUCKET'),
    accessChangeQueueUrl: get('ACCESS_CHANGE_QUEUE_URL'),
    userPoolId: get('COGNITO_USER_POOL_ID'),
    clientId: get('COGNITO_CLIENT_ID'),
    frontendOrigins: get('FRONTEND_ORIGINS').split(',').map((s) => s.trim()).filter(Boolean),
  };
}
