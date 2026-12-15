import { getCognitoIdToken } from '../auth/cognito';
import { getSessionUser } from '../auth/session';
import { USE_MOCK_AUTH } from '../config';
import { ApiError, type Api } from './types';

async function authHeaders(): Promise<Record<string, string>> {
  if (USE_MOCK_AUTH) {
    const user = getSessionUser();
    if (!user) throw new ApiError(401, 'Not signed in.');
    return { 'X-Dev-User-Id': user.userId };
  }
  try {
    const token = await getCognitoIdToken();
    return { Authorization: `Bearer ${token}` };
  } catch {
    throw new ApiError(401, 'Not signed in.');
  }
}

export function createHttpApi(baseUrl: string): Api {
  const base = baseUrl.replace(/\/$/, '');
  async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      ...(await authHeaders()),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    };
    let response: Response;
    try {
      response = await fetch(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, 'Cannot reach the API. Check that the backend is running.');
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(response.status, payload?.error?.message ?? `Request failed (${response.status}).`);
    }
    return response.status === 204 ? undefined as T : response.json();
  }
  const doc = (id: string) => `/documents/${encodeURIComponent(id)}`;
  const thread = (id: string, threadId: string) => `${doc(id)}/comments/${encodeURIComponent(threadId)}`;
  return {
    listDocuments: () => call('/documents'),
    createDocument: (title, language = 'python') => call('/documents', 'POST', { title, language }),
    getDocument: id => call(doc(id)),
    deleteDocument: id => call(doc(id), 'DELETE'),
    listCollaborators: id => call(`${doc(id)}/collaborators`),
    shareDocument: (id, email, role) => call(`${doc(id)}/collaborators`, 'POST', { email, role }),
    unshareDocument: (id, userId) => call(`${doc(id)}/collaborators/${encodeURIComponent(userId)}`, 'DELETE'),
    requestAccess: async (id, message) => { await call(`${doc(id)}/access-requests`, 'POST', message ? { message } : {}); },
    listAccessRequests: id => call(`${doc(id)}/access-requests`),
    approveAccessRequest: (id, userId, role) => call(`${doc(id)}/access-requests/${encodeURIComponent(userId)}/approve`, 'POST', { role }),
    denyAccessRequest: (id, userId) => call(`${doc(id)}/access-requests/${encodeURIComponent(userId)}/deny`, 'POST'),
    listVersions: id => call(`${doc(id)}/versions`),
    getVersionContent: async (id, versionId) => (await call<{ content: string }>(`${doc(id)}/versions/${encodeURIComponent(versionId)}/content`)).content,
    getRun: (id, jobId) => call(`${doc(id)}/runs/${encodeURIComponent(jobId)}`),
    listComments: (id, versionId) => call(`${doc(id)}/comments${versionId ? `?versionId=${encodeURIComponent(versionId)}` : ''}`),
    createComment: (id, input) => call(`${doc(id)}/comments`, 'POST', input),
    editComment: (id, threadId, body) => call(`${thread(id, threadId)}`, 'PUT', { body }),
    replyToComment: (id, threadId, body) => call(`${thread(id, threadId)}/replies`, 'POST', { body }),
    editReply: (id, threadId, replyId, body) => call(`${thread(id, threadId)}/replies/${encodeURIComponent(replyId)}`, 'PUT', { body }),
    resolveComment: (id, threadId) => call(`${thread(id, threadId)}/resolve`, 'POST'),
    reopenComment: (id, threadId) => call(`${thread(id, threadId)}/reopen`, 'POST'),
    // Local-only /dev routes, used when the editor runs without the collaboration server.
    loadContent: async id => (await call<{ content: string }>(`/dev${doc(id)}/content`)).content,
    saveContent: (id, content) => call(`/dev${doc(id)}/content`, 'PUT', { content }),
    createVersion: (id, label, content) => call(`/dev${doc(id)}/versions`, 'POST', { label, content }),
    startRun: (id, code, simulate) => call(`/dev${doc(id)}/runs`, 'POST', { code, simulate }),
  };
}
