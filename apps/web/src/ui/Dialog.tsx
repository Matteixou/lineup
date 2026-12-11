import { useEffect, useRef, type ReactNode } from 'react';

interface DialogProps {
  open: boolean;
  /** Fermeture demandée (Échap ou bouton) : le parent met `open` à faux. */
  onClose: () => void;
  labelledBy: string;
  describedBy?: string;
  /** Une fin de partie ne se ferme pas avec Échap. */
  dismissible?: boolean;
  children: ReactNode;
}

/** Boîte de dialogue modale native : piège du focus et Échap gérés par le navigateur. */
export function Dialog({
  open,
  onClose,
  labelledBy,
  describedBy,
  dismissible = true,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissible) onClose();
      }}
    >
      {open ? children : null}
    </dialog>
  );
}
