import { useId } from 'react';
import type { ReactNode } from 'react';

/** What a control needs to be linked to its label's field: its id, description and invalid state (A11Y-5). */
export interface FieldControl {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
}

interface FormFieldProps {
  label: string;
  error?: string;
  help?: string;
  /** The control, given the attributes that link it to its label, help and error. */
  children: (control: FieldControl) => ReactNode;
}

/** A labelled select, textarea or other control with its help and error (A11Y-5), like `TextField` for inputs. */
export function FormField({ label, error, help, children }: FormFieldProps) {
  const id = useId();
  const described = [help ? `${id}-help` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div className="text-field">
      {/* The control sits in the label (the base stylesheet styles `.field` controls); help and error stay outside it. */}
      <label className="field">
        <span>{label}</span>
        {children({ id, 'aria-describedby': described, 'aria-invalid': error ? true : undefined })}
      </label>
      {help && <small id={`${id}-help`} className="field-help">{help}</small>}
      {error && <small id={`${id}-error`} className="field-error">{error}</small>}
    </div>
  );
}
