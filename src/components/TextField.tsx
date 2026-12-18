import { useId } from 'react';
import type { InputHTMLAttributes, Ref } from 'react';

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  /** A translated error for this field, shown under it and linked to it (A11Y-5). */
  error?: string;
  help?: string;
  ref?: Ref<HTMLInputElement>;
}

/** A labelled text input with its help and error (A11Y-5). */
export function TextField({ label, error, help, ...input }: TextFieldProps) {
  const id = useId();
  const described = [help ? `${id}-help` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="text-field">
      {/* Help and errors stay outside the label, so the field's name is the label alone; they are its description. */}
      <label className="field">
        <span>{label}</span>
        <input aria-invalid={error ? true : undefined} aria-describedby={described} {...input} />
      </label>
      {help && <small id={`${id}-help`} className="field-help">{help}</small>}
      {error && <small id={`${id}-error`} className="field-error">{error}</small>}
    </div>
  );
}
