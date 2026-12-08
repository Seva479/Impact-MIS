import React, { useEffect, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import { formatDateDDMMYYYY, parseFlexibleDateToISO } from '../../utils/dateFormat';

export interface DateInputDDMMYYYYProps {
  value: string;
  onChange: (isoDate: string) => void;
  id?: string;
  required?: boolean;
  min?: string;
  max?: string;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  'aria-label'?: string;
}

/**
 * Locale-independent DD/MM/YYYY date input backed by canonical ISO YYYY-MM-DD values.
 * Always displays DD/MM/YYYY (e.g. 31/12/2026) regardless of OS/browser locale,
 * accepts typing as DD/MM/YYYY, DD-MM-YYYY, or DDMMYYYY (e.g. 31122026),
 * and provides a native calendar popup button.
 */
export const DateInputDDMMYYYY: React.FC<DateInputDDMMYYYYProps> = ({
  value,
  onChange,
  id,
  required,
  min,
  max,
  disabled,
  placeholder = 'DD/MM/YYYY',
  className = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-emerald-950',
  'aria-label': ariaLabel,
}) => {
  const [text, setText] = useState<string>(() => (value ? formatDateDDMMYYYY(value, '') : ''));
  const textInputRef = useRef<HTMLInputElement | null>(null);
  const nativePickerRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setText(value ? formatDateDDMMYYYY(value, '') : '');
  }, [value]);

  function validateRange(iso: string): string {
    if (!iso) return '';
    if (min && iso < min) {
      return `Date must be on or after ${formatDateDDMMYYYY(min)}`;
    }
    if (max && iso > max) {
      return `Date must be on or before ${formatDateDDMMYYYY(max)}`;
    }
    return '';
  }

  function handleTextChange(raw: string) {
    setText(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      textInputRef.current?.setCustomValidity('');
      onChange('');
      return;
    }

    // Only emit live updates once the user has typed a complete DD/MM/YYYY or DDMMYYYY
    const isComplete =
      /^\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4}$/.test(trimmed) ||
      /^\d{8}$/.test(trimmed) ||
      /^\d{4}-\d{2}-\d{2}$/.test(trimmed);

    if (isComplete) {
      const iso = parseFlexibleDateToISO(trimmed, '');
      if (iso) {
        textInputRef.current?.setCustomValidity(validateRange(iso));
        onChange(iso);
      } else {
        textInputRef.current?.setCustomValidity('Enter a valid date in DD/MM/YYYY format');
      }
    } else {
      textInputRef.current?.setCustomValidity('');
    }
  }

  function handleBlur() {
    const trimmed = text.trim();
    if (!trimmed) {
      textInputRef.current?.setCustomValidity('');
      if (value) onChange('');
      return;
    }
    const iso = parseFlexibleDateToISO(trimmed, '');
    if (iso) {
      const rangeErr = validateRange(iso);
      textInputRef.current?.setCustomValidity(rangeErr);
      setText(formatDateDDMMYYYY(iso, ''));
      if (iso !== value) onChange(iso);
    } else {
      textInputRef.current?.setCustomValidity('Enter a valid date in DD/MM/YYYY format');
    }
  }

  function openCalendarPicker() {
    if (disabled) return;
    const picker = nativePickerRef.current;
    if (!picker) return;
    if (typeof picker.showPicker === 'function') {
      try {
        picker.showPicker();
        return;
      } catch {
        // Fallback below if browser blocks showPicker
      }
    }
    picker.focus();
    picker.click();
  }

  return (
    <div className="relative flex w-full items-center">
      <input
        ref={textInputRef}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        required={required}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={text}
        onChange={(e) => handleTextChange(e.target.value)}
        onBlur={handleBlur}
        className={`w-full ${className} pr-9 tabular-nums`}
      />
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        aria-label={ariaLabel ? `Pick ${ariaLabel}` : 'Open calendar'}
        onClick={openCalendarPicker}
        className="absolute right-2.5 inline-flex items-center justify-center rounded p-1 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-900 disabled:opacity-40 cursor-pointer"
      >
        <Calendar className="h-4 w-4" />
      </button>
      <input
        ref={nativePickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''}
        min={min}
        max={max}
        disabled={disabled}
        onChange={(e) => {
          const picked = e.target.value;
          textInputRef.current?.setCustomValidity(validateRange(picked));
          setText(picked ? formatDateDDMMYYYY(picked, '') : '');
          onChange(picked);
        }}
        className="pointer-events-none absolute right-0 bottom-0 h-0 w-0 opacity-0"
      />
    </div>
  );
};
