import { useId, type ReactNode } from 'react';

interface FieldProps {
  label: string;
  error?: string;
  hint?: ReactNode;
  optional?: boolean;
  children: (props: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => ReactNode;
}

/** A form field with a visible label, optional hint and a friendly error message. */
export function Field({ label, error, hint, optional, children }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <label htmlFor={id} className="field-label">
        {label}
        {optional && <span className="field-optional"> (optional)</span>}
      </label>
      {hint && (
        <div id={hintId} className="field-hint">
          {hint}
        </div>
      )}
      {children({ id, 'aria-invalid': Boolean(error), 'aria-describedby': describedBy })}
      {error && (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <p className="form-error" role="alert">
      {message}
    </p>
  );
}

/**
 * Another device saved this record first (Sprint-06). Nothing from this form was saved. Load Latest fills
 * the form with what was saved there, so the owner can look and make their change again on top of it.
 */
export function StaleNotice({ onLoadLatest }: { onLoadLatest: () => void }) {
  return (
    <div className="stale-notice" role="alert">
      <p>
        <strong>This was changed on another device.</strong> Your changes were not saved.
      </p>
      <button type="button" className="btn btn-secondary" onClick={onLoadLatest}>
        Load Latest
      </button>
    </div>
  );
}
