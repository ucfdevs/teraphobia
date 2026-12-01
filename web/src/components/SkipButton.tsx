interface Props {
  onSkip(): void;
  disabled?: boolean;
}

export default function SkipButton({ onSkip, disabled = false }: Props) {
  return (
    <button type="button" className="btn-primary host-skip" onClick={onSkip} disabled={disabled}>
      Skip
    </button>
  );
}