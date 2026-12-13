export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV && !['development', 'test'].includes(env.NODE_ENV)) {
    throw new Error('Local impersonation auth is only available in development/test.');
  }
  const port = Number(env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  if (env.ENABLE_COLLAB_STUB && !['true', 'false'].includes(env.ENABLE_COLLAB_STUB)) {
    throw new Error('ENABLE_COLLAB_STUB must be true or false.');
  }
  // Push invalidation to the collaboration server: both or neither (unset disables it, e.g. in tests).
  const collabNotifyUrl = env.COLLAB_NOTIFY_URL || undefined;
  const collabNotifySecret = env.COLLAB_NOTIFY_SECRET || undefined;
  if (collabNotifyUrl && !collabNotifySecret) throw new Error('COLLAB_NOTIFY_URL needs COLLAB_NOTIFY_SECRET.');
  if (collabNotifySecret && !collabNotifyUrl) throw new Error('COLLAB_NOTIFY_SECRET needs COLLAB_NOTIFY_URL.');
  return {
    port,
    collabNotifyUrl,
    collabNotifySecret,
    host: env.HOST ?? '127.0.0.1',
    databasePath: env.DB_PATH ?? '.data/ccproject.sqlite',
    frontendOrigins: (env.FRONTEND_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173').split(',').map(s => s.trim()),
    enableCollabStub: env.ENABLE_COLLAB_STUB === 'true',
  };
}
