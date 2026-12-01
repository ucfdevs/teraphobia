interface Props {
  onSkip(): void;
  // While false the button looks off and onSkip ignores clicks, but it isn't disabled: that would drop keyboard
  // focus on every skip.
  ready: boolean;
  disabled?: boolean;
}

export default function SkipButton({ onSkip, ready, disabled = false }: Props) {
  return (
    <button
      type="button"
      className="btn-primary host-skip"
      onClick={onSkip}
      disabled={disabled}
      aria-disabled={!ready}
    >
      Skip
    </button>
  );
}