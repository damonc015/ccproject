// Local development uses the mock sign-in. Set VITE_AUTH_MODE=cognito for deployed builds
// once the Cognito client is wired in.
export const USE_MOCK_AUTH = import.meta.env.VITE_AUTH_MODE !== 'cognito';
export const USE_LOCAL_API = import.meta.env.VITE_API_MODE === 'local';
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:3001';
if (USE_LOCAL_API && !USE_MOCK_AUTH) throw new Error('The local API requires mock authentication.');
// Set: real collaboration server (Person 2). Unset: in-browser mock collaborator.
export const COLLAB_URL: string = import.meta.env.VITE_COLLAB_URL || '';
export const USE_COLLAB_SERVER = COLLAB_URL !== '';
// Locally the server authenticates with the dev identity, which only the local API understands.
if (USE_COLLAB_SERVER && !USE_LOCAL_API) throw new Error('VITE_COLLAB_URL requires VITE_API_MODE=local until Cognito tokens are wired in.');
