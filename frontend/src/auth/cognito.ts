import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserAttribute,
  CognitoUserPool,
  type CognitoUserSession,
} from 'amazon-cognito-identity-js';
import type { User } from '../api/types';
import { COGNITO_CLIENT_ID, COGNITO_USER_POOL_ID } from '../config';

let cachedPool: CognitoUserPool | null = null;

function getPool(): CognitoUserPool {
  if (!COGNITO_USER_POOL_ID || !COGNITO_CLIENT_ID) {
    throw new Error('Cognito user pool configuration is missing.');
  }
  if (!cachedPool) {
    cachedPool = new CognitoUserPool({
      UserPoolId: COGNITO_USER_POOL_ID,
      ClientId: COGNITO_CLIENT_ID,
    });
  }
  return cachedPool;
}

function cognitoUser(email: string): CognitoUser {
  return new CognitoUser({
    Username: email.trim().toLowerCase(),
    Pool: getPool(),
  });
}

function userFromSession(session: CognitoUserSession): User {
  const payload = session.getIdToken().decodePayload();
  const email = String(payload.email ?? '');
  return {
    userId: String(payload.sub),
    email,
    name: String(payload.name || email || 'User'),
  };
}

export function restoreCognitoSession(): Promise<{ user: User; idToken: string } | null> {
  const current = getPool().getCurrentUser();
  if (!current) return Promise.resolve(null);
  return new Promise((resolve) => {
    current.getSession((err: Error | null, session: CognitoUserSession | null) => {
      if (err || !session || !session.isValid()) {
        resolve(null);
        return;
      }
      resolve({
        user: userFromSession(session),
        idToken: session.getIdToken().getJwtToken(),
      });
    });
  });
}

export async function getCognitoIdToken(): Promise<string> {
  const session = await restoreCognitoSession();
  if (!session) throw new Error('Not signed in.');
  return session.idToken;
}

export function cognitoSignIn(email: string, password: string): Promise<User> {
  const normalized = email.trim().toLowerCase();
  const details = new AuthenticationDetails({ Username: normalized, Password: password });
  const user = cognitoUser(normalized);
  return new Promise((resolve, reject) => {
    user.authenticateUser(details, {
      onSuccess: (session) => resolve(userFromSession(session)),
      onFailure: (err) => reject(new Error(err?.message || 'Sign in failed.')),
      newPasswordRequired: () => reject(new Error('Password update is required for this account.')),
    });
  });
}

export function cognitoSignUp(email: string, password: string, name: string): Promise<void> {
  const normalized = email.trim().toLowerCase();
  const displayName = name.trim() || normalized.split('@')[0];
  const attrs = [
    new CognitoUserAttribute({ Name: 'email', Value: normalized }),
    new CognitoUserAttribute({ Name: 'name', Value: displayName }),
  ];
  return new Promise((resolve, reject) => {
    getPool().signUp(normalized, password, attrs, [], (err) => {
      if (err) reject(new Error(err.message || 'Sign up failed.'));
      else resolve();
    });
  });
}

export function cognitoConfirmSignUp(email: string, code: string): Promise<void> {
  const user = cognitoUser(email);
  return new Promise((resolve, reject) => {
    user.confirmRegistration(code.trim(), true, (err) => {
      if (err) reject(new Error(err.message || 'Verification failed.'));
      else resolve();
    });
  });
}

export function cognitoSignOut(): void {
  getPool().getCurrentUser()?.signOut();
}
