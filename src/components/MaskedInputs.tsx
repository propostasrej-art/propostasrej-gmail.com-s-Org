import React, { useEffect, useState } from 'react';
import {
  brDateToIso,
  centsDigitsToNumber,
  formatCurrencyBRLMask,
  isoToBrDate,
  isValidBrDate,
  maskDateBR,
  parsePastedCurrencyToNumber
} from '../utils/inputMasks';

interface DateMaskedInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value?: string | null;
  valueFormat?: 'br' | 'iso';
  onChangeValue: (nextValue: string) => void;
}

export const DateMaskedInput: React.FC<DateMaskedInputProps> = ({
  value,
  valueFormat = 'br',
  onChangeValue,
  onBlur,
  placeholder = 'dd/mm/aaaa',
  ...rest
}) => {
  const formatPropValue = (raw: string | null | undefined) =>
    valueFormat === 'iso' ? isoToBrDate(raw) : isoToBrDate(raw);

  const [displayText, setDisplayText] = useState<string>(() => formatPropValue(value));

  useEffect(() => {
    const incoming = formatPropValue(value);
    if (valueFormat === 'iso') {
      if (!value) {
        if (displayText.length === 10 || displayText === '') {
          setDisplayText('');
        }
      } else if (incoming && incoming !== displayText) {
        setDisplayText(incoming);
      }
    } else {
      setDisplayText(incoming);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, valueFormat]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const masked = maskDateBR(e.target.value);
    setDisplayText(masked);

    if (valueFormat === 'iso') {
      if (masked === '') {
        onChangeValue('');
      } else if (masked.length === 10 && isValidBrDate(masked)) {
        onChangeValue(brDateToIso(masked));
      }
    } else {
      onChangeValue(masked);
    }
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    if (valueFormat === 'iso') {
      if (displayText && displayText.length === 10 && isValidBrDate(displayText)) {
        const iso = brDateToIso(displayText);
        if (iso !== value) onChangeValue(iso);
      } else if (!displayText) {
        if (value) onChangeValue('');
      } else {
        setDisplayText(formatPropValue(value));
      }
    }
    onBlur?.(e);
  };

  return (
    <input
      {...rest}
      type="text"
      inputMode="numeric"
      maxLength={10}
      placeholder={placeholder}
      value={displayText}
      onChange={handleChange}
      onBlur={handleBlur}
    />
  );
};

interface CurrencyMaskedInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  value?: number | string | null;
  zeroAsEmpty?: boolean;
  onValueChange: (nextNumber: number) => void;
}

const resolveNumericValue = (val: number | string | null | undefined): number | null => {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const trimmed = String(val).trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/R\$/gi, '').replace(/\s+/g, '');
  const normalized = cleaned.includes(',')
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : cleaned;
  const parsed = parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
};

export const CurrencyMaskedInput: React.FC<CurrencyMaskedInputProps> = ({
  value,
  zeroAsEmpty = false,
  onValueChange,
  onFocus,
  onBlur,
  onPaste,
  placeholder = 'R$ 0,00',
  ...rest
}) => {
  const formatPropToDisplay = (val: number | string | null | undefined): string => {
    const num = resolveNumericValue(val);
    if (num === null) return '';
    if (zeroAsEmpty && num === 0) return '';
    return formatCurrencyBRLMask(num);
  };

  const [displayText, setDisplayText] = useState<string>(() => formatPropToDisplay(value));
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (!isFocused) {
      setDisplayText(formatPropToDisplay(value));
    } else {
      const incoming = resolveNumericValue(value);
      const current = displayText ? centsDigitsToNumber(displayText) : 0;
      if (incoming !== null && Math.abs(incoming - current) > 0.009) {
        setDisplayText(zeroAsEmpty && incoming === 0 ? '' : formatCurrencyBRLMask(incoming));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, zeroAsEmpty]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const digits = raw.replace(/\D/g, '');
    if (!digits) {
      setDisplayText('');
      onValueChange(0);
      return;
    }
    const num = centsDigitsToNumber(digits);
    setDisplayText(zeroAsEmpty && num === 0 ? '' : formatCurrencyBRLMask(num));
    onValueChange(num);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData?.getData('text');
    if (pasted) {
      e.preventDefault();
      const num = parsePastedCurrencyToNumber(pasted);
      setDisplayText(zeroAsEmpty && num === 0 ? '' : formatCurrencyBRLMask(num));
      onValueChange(num);
    }
    onPaste?.(e);
  };

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    setIsFocused(true);
    onFocus?.(e);
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    setIsFocused(false);
    setDisplayText(formatPropToDisplay(value));
    onBlur?.(e);
  };

  return (
    <input
      {...rest}
      type="text"
      inputMode="numeric"
      placeholder={placeholder}
      value={displayText}
      onChange={handleChange}
      onPaste={handlePaste}
      onFocus={handleFocus}
      onBlur={handleBlur}
    />
  );
};
