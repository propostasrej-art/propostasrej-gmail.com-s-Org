export const maskDateBR = (raw: string): string => {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
};

export const isoToBrDate = (raw: string | null | undefined): string => {
  const s = String(raw || '').trim();
  if (!s) return '';
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
  return maskDateBR(s);
};

export const isValidBrDate = (br: string): boolean => {
  const match = String(br || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return false;
  const day = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const year = parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2199) {
    return false;
  }
  const dt = new Date(year, month - 1, day);
  return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
};

export const brDateToIso = (br: string): string => {
  const match = String(br || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return '';
  return `${match[3]}-${match[2]}-${match[1]}`;
};

export const formatCurrencyBRLMask = (value: number | string | null | undefined): string => {
  if (value === null || value === undefined || value === '') return '';
  const num = typeof value === 'number' ? value : parseFloat(String(value).replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(num) || num < 0) return 'R$ 0,00';
  const cents = Math.round(num * 100);
  const absNum = cents / 100;
  return `R$ ${absNum.toLocaleString('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
};

export const centsDigitsToNumber = (raw: string): number => {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 15);
  if (!digits) return 0;
  return Number((parseInt(digits, 10) / 100).toFixed(2));
};

export const parsePastedCurrencyToNumber = (pasted: string): number => {
  const trimmed = String(pasted || '').trim();
  if (!trimmed) return 0;
  const cleaned = trimmed.replace(/R\$/gi, '').replace(/\s+/g, '');

  // Brazilian format with comma decimals (e.g., 250.000,00 or 1500,5)
  if (/^\d{1,3}(\.\d{3})*(,\d{1,2})?$/.test(cleaned) || /^\d+,\d{1,2}$/.test(cleaned)) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const n = parseFloat(normalized);
    return Number.isFinite(n) ? Math.max(0, Number(n.toFixed(2))) : 0;
  }

  // US/ISO decimal format (e.g., 250000.00 or 250000.5)
  if (/^\d+(\.\d{1,2})$/.test(cleaned)) {
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? Math.max(0, Number(n.toFixed(2))) : 0;
  }

  // Plain integer pasted (e.g., 250000) -> treat as whole reais unless has leading zero cents
  if (/^\d+$/.test(cleaned)) {
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? Math.max(0, Number(n.toFixed(2))) : 0;
  }

  return centsDigitsToNumber(cleaned);
};
