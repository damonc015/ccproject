// Local development uses the mock sign-in. Set VITE_AUTH_MODE=cognito for deployed builds.
export const USE_MOCK_AUTH = import.meta.env.VITE_AUTH_MODE !== 'cognito';
export const USE_LOCAL_API = import.meta.env.VITE_API_MODE === 'local';
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:3001';
export const USE_HTTP_API =
  USE_LOCAL_API ||
  import.meta.env.VITE_API_MODE === 'remote' ||
  import.meta.env.VITE_API_MODE === 'aws' ||
  (!USE_MOCK_AUTH && Boolean(import.meta.env.VITE_API_BASE_URL));
if (USE_LOCAL_API && !USE_MOCK_AUTH) throw new Error('The local API requires mock authentication.');

// Cognito User Pool from infra/lib/auth-stack.ts (docs/person1-handoff.md).
export const COGNITO_USER_POOL_ID = import.meta.env.VITE_COGNITO_USER_POOL_ID || 'us-east-1_KuEN8Pitm';
export const COGNITO_CLIENT_ID = import.meta.env.VITE_COGNITO_CLIENT_ID || '3lrbpjkidn8808nignbgsh8rj1';

// Set: real collaboration server (Person 2). Unset: in-browser mock collaborator.
// A path such as `/ws` means the same host as the page (CloudFront in AWS), over wss:// when the page is https://.
export function resolveCollabUrl(raw: string, page: { protocol: string; host: string } = window.location) {
  if (!raw.startsWith('/')) return raw;
  return `${page.protocol === 'https:' ? 'wss' : 'ws'}://${page.host}${raw}`;
}
export const COLLAB_URL: string = resolveCollabUrl(import.meta.env.VITE_COLLAB_URL || '');
export const USE_COLLAB_SERVER = COLLAB_URL !== '';
// Browser-only mock API has no backend for the collaboration server to authenticate against.
if (USE_COLLAB_SERVER && USE_MOCK_AUTH && !USE_LOCAL_API) {
  throw new Error('VITE_COLLAB_URL requires VITE_API_MODE=local when using mock authentication.');
}
