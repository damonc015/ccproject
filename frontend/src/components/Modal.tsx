import type { ReactNode } from 'react';
import { Dialog } from './ui/dialog';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export function Modal({ title, onClose, children }: Props) {
  return (
    <Dialog title={title} onClose={onClose}>
      {children}
    </Dialog>
  );
}
