import { useEffect, useRef } from 'react';

interface Props {
  onEnd(): void;
  disabled: boolean;
}

// Asks before ending the game. A native dialog, because window.confirm would freeze the page, and with it the
// host's connection.
export default function EndGameButton({ onEnd, disabled }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    // Socket.IO would hold a game:end sent while disconnected, and end the game on reconnect.
    if (disabled) dialogRef.current?.close();
  }, [disabled]);

  return (
    <>
      <button
        type="button"
        className="btn-secondary host-end-game"
        onClick={() => dialogRef.current?.showModal()}
        disabled={disabled}
      >
        End game
      </button>
      <dialog ref={dialogRef} className="host-dialog" aria-labelledby="end-title" aria-describedby="end-details">
        <h2 id="end-title" className="host-dialog-title">End the game for everyone?</h2>
        <p id="end-details" className="host-muted">Nobody wins, and this game won't be saved.</p>
        <div className="host-dialog-actions">
          {/* First, so the dialog opens with it focused and a stray Enter keeps playing. */}
          <button type="button" className="btn-secondary" onClick={() => dialogRef.current?.close()}>Keep playing</button>
          <button
            type="button"
            className="btn-secondary host-dialog-danger"
            onClick={() => {
              dialogRef.current?.close();
              onEnd();
            }}
          >
            End game
          </button>
        </div>
      </dialog>
    </>
  );
}
