import { useState, type FormEvent } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { DEMO_CONFIRM_CODE, DEMO_EMAIL, useAuth } from '../auth/AuthContext';
import { USE_MOCK_AUTH, USE_LOCAL_API } from '../config';
import { Button } from '../components/ui/button';
import { ErrorText } from '../components/ui/feedback';
import { Input, Label } from '../components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs';
import { errMsg, useTheme } from '../util';

type Mode = 'signin' | 'signup' | 'confirm';

export function Login() {
  const auth = useAuth();
  const location = useLocation();
  useTheme();
  const [mode, setMode] = useState<Mode>('signin');
  // Mock mode opens with the demo account filled in, so sign-in is one click.
  const [email, setEmail] = useState(USE_MOCK_AUTH ? DEMO_EMAIL : '');
  const [password, setPassword] = useState(USE_MOCK_AUTH ? 'demo-password' : '');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Back to the page that sent us here (a shared link), else the document list. Router state is
  // set only by Protected, and Navigate stays inside the app, so this cannot redirect off-site.
  const from = (location.state as { from?: string } | null)?.from;
  if (auth.user) return <Navigate to={from?.startsWith('/') ? from : '/'} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'signin') await auth.signIn(email, password);
      else if (mode === 'signup') {
        await auth.signUp(email, password, name);
        setMode('confirm');
      } else {
        await auth.confirmSignUp(email, code);
        if (!USE_MOCK_AUTH && password) await auth.signIn(email, password);
        else if (!USE_MOCK_AUTH) setMode('signin');
      }
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  const switchTo = (m: Mode) => {
    // The demo account already exists, so the create-account form starts empty.
    if (m === 'signup' && email === DEMO_EMAIL) {
      setEmail('');
      setPassword('');
    }
    setMode(m);
    setError('');
  };

  const hint = 'text-[12.5px] text-muted-foreground';

  return (
    <div className="grid min-h-full place-items-center p-4">
      <form className="flex w-full max-w-[380px] flex-col gap-3.5 rounded-xl border bg-card p-7" onSubmit={submit}>
        <div className="flex items-center justify-center gap-2 text-xl font-bold">
          <span className="rounded-md bg-primary px-1.5 py-0.5 font-mono text-[0.8em] text-primary-foreground">{'{ }'}</span> CollabCode
        </div>

        {/* The switcher only appears when registration exists (not with the local API's seeded users). */}
        {mode !== 'confirm' && !USE_LOCAL_API && (
          <Tabs value={mode} onValueChange={(v) => switchTo(v as Mode)}>
            <TabsList>
              <TabsTrigger value="signin">Sign in</TabsTrigger>
              <TabsTrigger value="signup">Create account</TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        {mode === 'confirm' ? (
          <>
            <p>
              We sent a verification code to <strong>{email}</strong>.
            </p>
            <Label>
              Verification code
              <Input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoFocus required />
            </Label>
            <p className={hint}>
              {USE_MOCK_AUTH
                ? `Demo mode: no email is sent. The code is ${DEMO_CONFIRM_CODE}.`
                : 'Check your email for the 6-digit verification code.'}
            </p>
          </>
        ) : (
          <>
            {mode === 'signup' && (
              <Label>
                Name
                <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
              </Label>
            )}
            <Label>
              Email
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </Label>
            <Label>
              Password
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                minLength={8}
                required
              />
            </Label>
          </>
        )}

        {error && <ErrorText>{error}</ErrorText>}

        <Button size="lg" className="w-full" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : 'Verify and continue'}
        </Button>

        {mode === 'signin' && USE_MOCK_AUTH && (
          <p className={`${hint} text-center`}>{USE_LOCAL_API
            ? 'Local test accounts: demo@example.com, grace@example.com, linus@example.com, outsider@example.com. Any password of 8+ characters works. Registration is disabled in this mode.'
            : 'Demo mode: the demo account is filled in. Any password of 8+ characters works.'}</p>
        )}
        {mode === 'confirm' && (
          <Button type="button" variant="ghost" className="w-full" onClick={() => switchTo('signup')}>
            Back
          </Button>
        )}
      </form>
    </div>
  );
}
