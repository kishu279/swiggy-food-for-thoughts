import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="cd-field">
      <label className="cd-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {hint ? <span className="cd-muted">{hint}</span> : null}
      {error ? (
        <span className="cd-field-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function Input({
  label,
  hint,
  error,
  id,
  className = "",
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
}) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  return (
    <Field label={label} hint={hint} error={error} htmlFor={fieldId}>
      <input
        id={fieldId}
        className={`cd-input ${className}`.trim()}
        aria-invalid={Boolean(error) || undefined}
        {...rest}
      />
    </Field>
  );
}

export function Select({
  label,
  hint,
  error,
  id,
  className = "",
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
}) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  return (
    <Field label={label} hint={hint} error={error} htmlFor={fieldId}>
      <select
        id={fieldId}
        className={`cd-input ${className}`.trim()}
        aria-invalid={Boolean(error) || undefined}
        {...rest}
      >
        {children}
      </select>
    </Field>
  );
}

export function TextArea({
  label,
  hint,
  error,
  id,
  className = "",
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
}) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  return (
    <Field label={label} hint={hint} error={error} htmlFor={fieldId}>
      <textarea
        id={fieldId}
        className={`cd-input ${className}`.trim()}
        aria-invalid={Boolean(error) || undefined}
        rows={3}
        {...rest}
      />
    </Field>
  );
}
