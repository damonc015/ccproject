// Pure message checks for LF4, kept apart from the AWS SDK so they can be unit tested.

/** Interpreted languages only; see "Why no compiled languages" in architecture-writeup.md. */
export const LANGUAGES = Object.freeze(['python', 'javascript']);
export const MAX_CODE = 7000;
export const MAX_TIMEOUT = 10;

export function clampTimeout(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return MAX_TIMEOUT;
  return Math.min(MAX_TIMEOUT, Math.max(1, Math.floor(value)));
}

/**
 * Parses one SQS body. Returns null for unparseable bodies (nothing to report),
 * { jobId, error } when the job must fail, or { message } when it can run.
 */
export function parseMessage(body) {
  let message;
  try {
    message = JSON.parse(body);
  } catch {
    return null;
  }
  const jobId = typeof message?.jobId === 'string' ? message.jobId : '';
  const code = typeof message?.code === 'string' ? message.code : '';
  const language = typeof message?.language === 'string' ? message.language : '';
  if (!jobId || !code) return { jobId, error: 'DISPATCH_FAILED' };
  if (!LANGUAGES.includes(language)) return { jobId, error: 'BAD_LANGUAGE' };
  if (code.length > MAX_CODE) return { jobId, error: 'CODE_TOO_LARGE' };
  return { message: { ...message, jobId, code, language } };
}

/** Environment for the sandbox container; LANGUAGE picks the interpreter in runner.py. */
export function sandboxEnvironment(message, tableName) {
  return [
    { name: 'JOB_ID', value: message.jobId },
    { name: 'TABLE_NAME', value: tableName },
    { name: 'CODE', value: message.code },
    { name: 'LANGUAGE', value: message.language },
    { name: 'STDIN', value: message.stdin ?? '' },
    { name: 'TIMEOUT_SEC', value: String(clampTimeout(message.timeoutSec)) },
    { name: 'LOCAL_ONLY', value: '0' },
  ];
}
