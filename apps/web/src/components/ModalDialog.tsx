import {
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type ReactNode,
} from "react";

/** The backdrop belongs to the dialog element, and so does the dialog's own padding. */
function onBackdrop({ target, currentTarget, clientX, clientY }: MouseEvent) {
  if (target !== currentTarget) return false;
  const box = currentTarget.getBoundingClientRect();
  return (
    clientX < box.left ||
    clientX > box.right ||
    clientY < box.top ||
    clientY > box.bottom
  );
}

/** A native modal that closes on Escape and on a click outside it. */
export function ModalDialog({
  className,
  label,
  close,
  children,
}: {
  className: string;
  label: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Text selected past the edge ends outside, but was not pressed there.
  const pressed = useRef(false);
  // Close before React removes the dialog, or the opener does not get focus back.
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={className}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onMouseDown={(event) => {
        pressed.current = onBackdrop(event);
      }}
      onClick={(event) => {
        if (pressed.current && onBackdrop(event)) close();
      }}
    >
      {children}
    </dialog>
  );
}
