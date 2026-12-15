import { useEffect, useState, type FormEvent } from 'react';
import { api, type AccessRequest, type Collaborator, type Role } from '../api';
import { USE_HTTP_API } from '../config';
import { errMsg } from '../util';
import { Modal } from './Modal';
import { Badge, roleTone } from './ui/badge';
import { Button } from './ui/button';
import { ErrorText } from './ui/feedback';
import { IconX } from './ui/icons';
import { Input } from './ui/input';
import { Select } from './ui/select';

const ROLE_OPTIONS: { value: Role; label: string }[] = [{ value: 'editor', label: 'Editor' }, { value: 'commenter', label: 'Commenter' }, { value: 'viewer', label: 'Viewer' }];

interface Props {
  documentId: string;
  myRole: Role;
  onClose: () => void;
}

export function ShareDialog({ documentId, myRole, onClose }: Props) {
  const [people, setPeople] = useState<Collaborator[] | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const isOwner = myRole === 'owner';
  // D-46: pending requests from people who opened the link without access (owner only).
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [requestRoles, setRequestRoles] = useState<Record<string, Role>>({});

  useEffect(() => {
    api.listCollaborators(documentId).then(setPeople).catch((e) => setError(errMsg(e)));
    if (isOwner && USE_HTTP_API) api.listAccessRequests(documentId).then(setRequests).catch((e) => setError(errMsg(e)));
  }, [documentId, isOwner]);

  async function decide(request: AccessRequest, approve: boolean) {
    try {
      if (approve) setPeople(await api.approveAccessRequest(documentId, request.userId, requestRoles[request.userId] ?? 'viewer'));
      else await api.denyAccessRequest(documentId, request.userId);
      setRequests((all) => all.filter((r) => r.userId !== request.userId));
      setError('');
    } catch (e) {
      setError(errMsg(e));
    }
  }

  const apply = (p: Promise<Collaborator[]>) =>
    p
      .then((next) => {
        setPeople(next);
        setError('');
      })
      .catch((e) => setError(errMsg(e)));

  async function add(e: FormEvent) {
    e.preventDefault();
    await apply(api.shareDocument(documentId, email, role));
    setEmail('');
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError('Could not copy the link.');
    }
  }

  return (
    <Modal title="Share document" onClose={onClose}>
      <div className="flex flex-col gap-3.5">
        {isOwner ? (
          <form className="flex items-center gap-2" onSubmit={add}>
            <Input type="email" className="flex-1" placeholder="Add people by email" value={email} onChange={(e) => setEmail(e.target.value)} required aria-label="Email to share with" />
            <Select<Role> label="Role" value={role} onValueChange={setRole} options={ROLE_OPTIONS} className="w-[130px]" />
            <Button>Share</Button>
          </form>
        ) : (
          <p className="text-[12.5px] text-muted-foreground">Only the owner can change who has access.</p>
        )}

        {error && <ErrorText>{error}</ErrorText>}

        <ul aria-label="People with access" className="m-0 flex list-none flex-col gap-1.5 p-0">
          {people === null && <li className="text-muted-foreground">Loading…</li>}
          {people?.map((p) => (
            <li key={p.userId} className="flex items-center gap-2.5 py-1">
              <span className="grid size-[30px] flex-none place-items-center rounded-full bg-muted-foreground text-xs font-semibold text-card">
                {p.name[0]?.toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <strong>{p.name}</strong>
                <span className="block text-[12.5px] text-muted-foreground">{p.email}</span>
              </span>
              {isOwner && p.role !== 'owner' ? (
                <>
                  <Select<Role>
                    label={`Role for ${p.name}`}
                    value={p.role}
                    onValueChange={(next) => apply(api.shareDocument(documentId, p.email, next))}
                    options={ROLE_OPTIONS}
                    className="w-[130px]"
                  />
                  <Button variant="ghost" size="icon" title="Remove access" aria-label={`Remove ${p.name}`} onClick={() => apply(api.unshareDocument(documentId, p.userId))}>
                    <IconX />
                  </Button>
                </>
              ) : (
                <Badge tone={roleTone(p.role)}>{p.role}</Badge>
              )}
            </li>
          ))}
        </ul>

        {requests.length > 0 && (
          <section className="flex flex-col gap-1.5 border-t pt-3">
            <h3 className="m-0 text-[13px] font-semibold">Access requests ({requests.length})</h3>
            <ul aria-label="Access requests" className="m-0 flex list-none flex-col gap-1.5 p-0">
              {requests.map((r) => (
                <li key={r.userId} className="flex items-center gap-2.5 py-1">
                  <span className="grid size-[30px] flex-none place-items-center rounded-full bg-muted-foreground text-xs font-semibold text-card">
                    {r.name[0]?.toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong>{r.name}</strong>
                    <span className="block text-[12.5px] text-muted-foreground">{r.email}</span>
                    {r.message && <span className="block text-[12.5px] italic">"{r.message}"</span>}
                  </span>
                  <Select<Role>
                    label={`Role for ${r.name}`}
                    value={requestRoles[r.userId] ?? 'viewer'}
                    onValueChange={(next) => setRequestRoles((all) => ({ ...all, [r.userId]: next }))}
                    options={ROLE_OPTIONS}
                    className="w-[120px]"
                  />
                  <Button size="sm" onClick={() => decide(r, true)}>Approve</Button>
                  <Button size="sm" variant="ghost" onClick={() => decide(r, false)}>Deny</Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={copyLink}>
            {copied ? 'Link copied' : 'Copy link'}
          </Button>
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    </Modal>
  );
}
