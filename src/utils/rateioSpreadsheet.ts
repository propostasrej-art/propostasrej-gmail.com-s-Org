import ExcelJS from 'exceljs';
import {
  CargoCadastro,
  CommissionedParty,
  Empreendimento,
  ExtractionResult,
  FormaPagamentoComissao,
  InstallmentTypeConfig,
  PaymentInstallment
} from '../types';
import {
  CommissionResult,
  isExcludedFromCommissionBase,
  processarProposta
} from '../lib/commissionCalculator';
import {
  WaterfallInstallmentResult,
  WaterfallParticipant,
  WaterfallResult
} from '../lib/waterfallCalculator';

export interface ParsedWebropayPagadorInfo {
  nome: string;
  email: string;
  cpf: string;
  telefone: string;
  cep: string;
  endereco: string;
  empreendimento: string;
  torre: string;
  unidade: string;
  dataVenda: string;
  valorVenda: number;
  valorComissao: number;
}

export interface ParsedRateioSpreadsheetResult {
  metadata: {
    empreendimento: string;
    unidade: string;
    torre: string;
    comprador: string;
    formaPagamento: FormaPagamentoComissao;
    vgvInformado: number | null;
    comissaoGlobalInformada: number | null;
  };
  payments: PaymentInstallment[];
  commissionedParties: CommissionedParty[];
  hasExplicitCargos: boolean;
  valorTotalProposta: number;
  baseVendaTotal: number;
  percentualComissao: number;
  warnings: string[];
  pagadorInfo?: ParsedWebropayPagadorInfo;
  directWaterfall?: WaterfallResult;
}

const DEFAULT_FALLBACK_PARTIES: CommissionedParty[] = [
  { role: 'Corretor', name: '', percentage: 2.5, comissaoTipo: 'PERCENTUAL', comissaoValor: 0, taxaPremio: 0, premioTipo: 'PERCENTUAL', premioValor: 0, deduction: 0, hideAndSum: false },
  { role: 'Gerente', name: '', percentage: 0.5, comissaoTipo: 'PERCENTUAL', comissaoValor: 0, taxaPremio: 0, premioTipo: 'PERCENTUAL', premioValor: 0, deduction: 0, hideAndSum: false },
  { role: 'Diretor de Vendas', name: '', percentage: 0.2, comissaoTipo: 'PERCENTUAL', comissaoValor: 0, taxaPremio: 0, premioTipo: 'PERCENTUAL', premioValor: 0, deduction: 0, hideAndSum: false },
  { role: 'Diretor Comercial 1', name: '', percentage: 0.4, comissaoTipo: 'PERCENTUAL', comissaoValor: 0, taxaPremio: 0, premioTipo: 'PERCENTUAL', premioValor: 0, deduction: 0, hideAndSum: false },
  { role: 'Diretor Comercial 3', name: '', percentage: 0.4, comissaoTipo: 'PERCENTUAL', comissaoValor: 0, taxaPremio: 0, premioTipo: 'PERCENTUAL', premioValor: 0, deduction: 0, hideAndSum: false },
  { role: 'Jurídico', name: '', percentage: 0.1, comissaoTipo: 'PERCENTUAL', comissaoValor: 0, taxaPremio: 0, premioTipo: 'PERCENTUAL', premioValor: 0, deduction: 0, hideAndSum: false },
  { role: 'Imobiliária', name: '', percentage: 0.9, comissaoTipo: 'PERCENTUAL', comissaoValor: 0, taxaPremio: 0, premioTipo: 'PERCENTUAL', premioValor: 0, deduction: 0, hideAndSum: false },
];

function normalizeHeaderKey(val: unknown): string {
  return String(val ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9%$]+/g, ' ')
    .trim();
}

function unwrapExcelCellValue(raw: unknown, fallbackText?: string): unknown {
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) return raw;
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if ('result' in obj) {
      if (obj.result !== undefined && obj.result !== null && obj.result !== '') {
        return unwrapExcelCellValue(obj.result, fallbackText);
      }
      if (fallbackText && fallbackText.trim() !== '') {
        return fallbackText.trim();
      }
      return '';
    }
    if ('error' in obj && !('result' in obj)) {
      return '';
    }
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText.map((part: any) => String(part?.text ?? '')).join('');
    }
    if ('text' in obj) {
      return String(obj.text ?? '');
    }
    if ('hyperlink' in obj) {
      return String(obj.text ?? obj.hyperlink ?? '');
    }
  }
  return raw;
}

export function parsePtBrNumber(raw: unknown): number {
  const unwrapped = unwrapExcelCellValue(raw);
  if (typeof unwrapped === 'number') {
    return Number.isFinite(unwrapped) ? unwrapped : 0;
  }
  const str = String(unwrapped ?? '')
    .replace(/R\$/gi, '')
    .replace(/%/g, '')
    .replace(/\s+/g, '')
    .trim();
  if (!str) return 0;

  // Apenas separadores de milhar brasileiros sem decimais (ex: 15.000 ou 1.250.000)
  if (/^-?\d{1,3}(\.\d{3})+$/.test(str)) {
    const parsed = Number(str.replace(/\./g, ''));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  const lastComma = str.lastIndexOf(',');
  const lastDot = str.lastIndexOf('.');

  let normalized = str;
  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      normalized = str.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = str.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    normalized = str.replace(',', '.');
  }

  const cleaned = normalized.replace(/[^0-9.-]/g, '');
  const parsed = parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parsePercentAwareNumber(raw: unknown, numFmt?: string): number {
  const unwrapped = unwrapExcelCellValue(raw);
  const strRaw = typeof unwrapped === 'string' ? unwrapped.trim() : '';
  const hasPercentFmt = Boolean(numFmt && numFmt.includes('%'));

  if (typeof unwrapped === 'number') {
    if (hasPercentFmt) {
      return Number((unwrapped * 100).toFixed(10));
    }
    return Number.isFinite(unwrapped) ? unwrapped : 0;
  }

  const val = parsePtBrNumber(strRaw);
  return val;
}

function formatDatePartsBR(day: number, month: number, year: number): string {
  const dd = String(day).padStart(2, '0');
  const mm = String(month).padStart(2, '0');
  const fullYear = year < 100 ? (year >= 70 ? 1900 + year : 2000 + year) : year;
  return `${dd}/${mm}/${fullYear}`;
}

export function normalizeDateBR(raw: unknown): string {
  const unwrapped = unwrapExcelCellValue(raw);
  if (!unwrapped && unwrapped !== 0) return '';

  if (unwrapped instanceof Date && !isNaN(unwrapped.getTime())) {
    return formatDatePartsBR(
      unwrapped.getUTCDate(),
      unwrapped.getUTCMonth() + 1,
      unwrapped.getUTCFullYear()
    );
  }

  if (typeof unwrapped === 'number' && unwrapped > 20000 && unwrapped < 90000) {
    // Excel serial date epoch (1899-12-30 UTC)
    const utcMs = Date.UTC(1899, 11, 30) + Math.round(unwrapped) * 86400000;
    const d = new Date(utcMs);
    if (!isNaN(d.getTime())) {
      return formatDatePartsBR(d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCFullYear());
    }
  }

  const str = String(unwrapped).trim();
  if (!str) return '';

  // ISO YYYY-MM-DD
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return formatDatePartsBR(Number(isoMatch[3]), Number(isoMatch[2]), Number(isoMatch[1]));
  }

  // BR DD/MM/YYYY or DD-MM-YYYY
  const brMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (brMatch) {
    return formatDatePartsBR(Number(brMatch[1]), Number(brMatch[2]), Number(brMatch[3]));
  }

  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return formatDatePartsBR(parsed.getUTCDate(), parsed.getUTCMonth() + 1, parsed.getUTCFullYear());
  }

  return str;
}

function parseFormaPagamento(raw: unknown): FormaPagamentoComissao {
  const norm = normalizeHeaderKey(raw).toUpperCase();
  if (norm.includes('NF') || norm.includes('REPASSE')) return 'NF/REPASSE';
  if (norm.includes('INCORPORADOR')) return 'PAGADORIA INCORPORADOR';
  return 'PAGADORIA';
}

function parseBooleanSimNao(raw: unknown): boolean {
  const norm = normalizeHeaderKey(raw);
  return norm === 'sim' || norm === 's' || norm === 'yes' || norm === 'true' || norm === '1' || norm === 'x' || norm === 'ocultar';
}

function parseMode(raw: unknown): 'PERCENTUAL' | 'VALOR' {
  const norm = normalizeHeaderKey(raw);
  if (norm.includes('valor') || norm.includes('r$') || norm === 'v' || norm === '$') {
    return 'VALOR';
  }
  return 'PERCENTUAL';
}

function parseDeducaoTipo(raw: unknown): 'PERCENTUAL' | 'VALOR' | undefined {
  const norm = normalizeHeaderKey(raw);
  if (!norm) return undefined;
  if (norm.includes('valor') || norm.includes('r$') || norm === 'v' || norm === '$') return 'VALOR';
  if (norm.includes('perc') || norm.includes('%') || norm === 'p') return 'PERCENTUAL';
  return undefined;
}

interface RawCell {
  value: unknown;
  numFmt?: string;
}

interface SheetGrid {
  name: string;
  rows: RawCell[][];
}

function parseCsvLines(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === '"') {
      if (inQuotes && next === '"') {
        currentField += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && next === '\n') i++;
      currentRow.push(currentField.trim());
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    rows.push(currentRow);
  }
  return rows;
}

async function readFileToGrids(file: File): Promise<SheetGrid[]> {
  const lowerName = (file.name || '').toLowerCase();
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt')) {
    let rawText = await file.text();
    if (rawText.includes('\uFFFD') && typeof file.arrayBuffer === 'function') {
      try {
        const ab = await file.arrayBuffer();
        rawText = new TextDecoder('windows-1252').decode(ab);
      } catch {
        // mantém texto UTF-8 caso TextDecoder não suporte windows-1252
      }
    }
    rawText = rawText.replace(/^\uFEFF/, '');
    const firstNonEmpty = rawText.split(/\r?\n/).find(l => l.trim().length > 0) || '';
    const semiCount = (firstNonEmpty.match(/;/g) || []).length;
    const commaCount = (firstNonEmpty.match(/,/g) || []).length;
    const tabCount = (firstNonEmpty.match(/\t/g) || []).length;
    const delimiter = tabCount > semiCount && tabCount > commaCount ? '\t' : semiCount >= commaCount ? ';' : ',';
    const parsedRows = parseCsvLines(rawText, delimiter);
    return [{
      name: 'CSV',
      rows: parsedRows.map(r => r.map(v => ({ value: v })))
    }];
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer.slice(0, 4));
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new Error(
      'Formato .xls antigo não é suportado diretamente. Salve o arquivo no Excel como .xlsx ou .csv (ou utilize a Planilha Modelo .xlsx) e tente novamente.'
    );
  }

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    if (msg.toLowerCase().includes('zip') || msg.toLowerCase().includes('central directory')) {
      throw new Error(
        'Não foi possível abrir o arquivo como planilha .xlsx válida. Verifique se o arquivo não está corrompido ou em formato .xls antigo e tente salvar novamente como .xlsx ou .csv.'
      );
    }
    throw err;
  }

  const grids: SheetGrid[] = [];
  workbook.eachSheet((ws) => {
    const rows: RawCell[][] = [];
    const maxRow = ws.rowCount;
    const maxCol = Math.max(ws.columnCount, 12);
    for (let r = 1; r <= maxRow; r++) {
      const row = ws.getRow(r);
      const cells: RawCell[] = [];
      for (let c = 1; c <= maxCol; c++) {
        const cell = row.getCell(c);
        const fallbackText = typeof cell.value === 'object' && cell.value !== null && 'result' in cell.value
          ? (() => {
              try { return cell.text; } catch { return ''; }
            })()
          : '';
        cells.push({
          value: unwrapExcelCellValue(cell.value, fallbackText),
          numFmt: typeof cell.numFmt === 'string' ? cell.numFmt : undefined
        });
      }
      rows.push(cells);
    }
    grids.push({ name: ws.name, rows });
  });

  return grids;
}

function stripHeaderNotes(val: unknown): string {
  const withoutParens = String(val ?? '').replace(/\([^)]*\)/g, ' ');
  return normalizeHeaderKey(withoutParens);
}

function matchColumnAlias(headerNorm: string, aliases: string[], headerWithoutNotes?: string): boolean {
  const candidates = [headerNorm, headerWithoutNotes || ''].filter(Boolean);
  for (const h of candidates) {
    if (h.length > 48) continue;
    if (aliases.some(alias => h === alias || h.includes(alias))) {
      return true;
    }
  }
  return false;
}

function isLikelyMergedBannerRow(norms: string[]): boolean {
  const nonEmpty = norms.filter(Boolean);
  if (nonEmpty.length >= 2 && new Set(nonEmpty).size === 1) return true;
  return false;
}

interface ParcelaColumnsMap {
  headerRowIdx: number;
  score: number;
  tipo: number;
  quantidade: number;
  valorUnitario: number;
  vencimento: number;
  valorTotal: number;
  deducao: number;
  tipoDeducao: number;
}

function detectParcelaCandidates(rows: RawCell[][]): ParcelaColumnsMap[] {
  const candidates: ParcelaColumnsMap[] = [];
  const limit = Math.min(rows.length, 150);

  for (let r = 0; r < limit; r++) {
    const row = rows[r];
    const norms = row.map(c => normalizeHeaderKey(c.value));
    const cleanNorms = row.map(c => stripHeaderNotes(c.value));
    if (isLikelyMergedBannerRow(norms)) continue;

    // Ignorar linhas de metadados chave-valor (ex: VGV Total (R$) | 500000 | Opcional...)
    const firstCol = cleanNorms[0] || '';
    if (
      firstCol.startsWith('empreendimento') ||
      firstCol.startsWith('unidade') ||
      firstCol.startsWith('torre') ||
      firstCol.startsWith('comprador') ||
      firstCol.startsWith('modalidade') ||
      firstCol.startsWith('vgv') ||
      firstCol.includes('comissao global')
    ) {
      continue;
    }

    const tipoIdx = norms.findIndex((n, i) =>
      matchColumnAlias(
        n,
        ['tipo de parcela', 'tipo parcela', 'serie', 'descricao', 'condicao', 'evento', 'rubrica', 'historico', 'natureza'],
        cleanNorms[i]
      ) ||
      n === 'tipo' ||
      cleanNorms[i] === 'tipo' ||
      n === 'parcela' ||
      cleanNorms[i] === 'parcela'
    );

    const qtdIdx = norms.findIndex((n, i) =>
      i !== tipoIdx &&
      matchColumnAlias(n, ['quantidade', 'qtd', 'qtde', 'quant', 'n parcelas', 'num parcelas', 'numero de parcelas', 'parcelas'], cleanNorms[i])
    );

    const vencIdx = norms.findIndex((n, i) =>
      i !== tipoIdx &&
      i !== qtdIdx &&
      matchColumnAlias(n, ['1 vencimento', 'primeiro vencimento', 'vencimento', 'dt venc', 'data vencimento', 'data', 'competencia'], cleanNorms[i])
    );

    const totalIdx = norms.findIndex((n, i) =>
      i !== tipoIdx &&
      i !== qtdIdx &&
      i !== vencIdx &&
      matchColumnAlias(n, ['valor total', 'vlr total', 'total parcela', 'total da serie', 'subtotal', 'total'], cleanNorms[i])
    );

    const unitIdx = norms.findIndex((n, i) =>
      i !== tipoIdx &&
      i !== qtdIdx &&
      i !== vencIdx &&
      i !== totalIdx &&
      matchColumnAlias(
        n,
        ['valor unitario', 'vlr unitario', 'valor da parcela', 'valor parcela', 'valor unit', 'vlr unit', 'vlr parcela', 'valor mensal', 'valor bruto', 'valor nominal', 'montante', 'preco', 'unitario', 'valor', 'vlr'],
        cleanNorms[i]
      )
    );

    const dedIdx = norms.findIndex((n, i) =>
      i !== tipoIdx &&
      i !== unitIdx &&
      i !== totalIdx &&
      (n === 'deducao' || cleanNorms[i] === 'deducao' || matchColumnAlias(n, ['deducao valor', 'valor deducao', 'limite deducao', 'deducao', 'retencao'], cleanNorms[i]))
    );

    const tipoDedIdx = norms.findIndex((n, i) =>
      i !== dedIdx && matchColumnAlias(n, ['tipo deducao', 'modo deducao'], cleanNorms[i])
    );

    // Só considera tabela de cargos se houver explicitamente coluna "cargo" e não houver coluna de quantidade/valor unitário
    const cargoIdx = norms.findIndex((n, i) => n === 'cargo' || cleanNorms[i] === 'cargo');
    const isStrictlyCargoTable = cargoIdx !== -1 && qtdIdx === -1 && unitIdx === -1;
    if (isStrictlyCargoTable) continue;

    const hasValueCol = unitIdx !== -1 || totalIdx !== -1;
    if (!hasValueCol) continue;

    // Aceita com coluna de tipo OU fallback (vencimento + valor sem coluna de tipo explícita)
    if (tipoIdx === -1 && vencIdx === -1) continue;

    let score = 0;
    if (tipoIdx !== -1) score += 3;
    if (qtdIdx !== -1) score += 2;
    if (unitIdx !== -1) score += 2;
    if (totalIdx !== -1) score += 2;
    if (vencIdx !== -1) score += 2;
    if (cleanNorms[tipoIdx] === 'tipo de parcela' || cleanNorms[tipoIdx] === 'tipo parcela') score += 3;

    candidates.push({
      headerRowIdx: r,
      score,
      tipo: tipoIdx,
      quantidade: qtdIdx,
      valorUnitario: unitIdx,
      vencimento: vencIdx,
      valorTotal: totalIdx,
      deducao: dedIdx,
      tipoDeducao: tipoDedIdx
    });
  }

  return candidates.sort((a, b) => b.score - a.score || a.headerRowIdx - b.headerRowIdx);
}

interface CargoColumnsMap {
  headerRowIdx: number;
  cargo: number;
  nome: number;
  comissao: number;
  modoComissao: number;
  premio: number;
  modoPremio: number;
  percParcela: number;
  ocultar: number;
}

function detectCargoHeader(rows: RawCell[][]): CargoColumnsMap | null {
  for (let r = 0; r < Math.min(rows.length, 100); r++) {
    const row = rows[r];
    const norms = row.map(c => normalizeHeaderKey(c.value));
    const cleanNorms = row.map(c => stripHeaderNotes(c.value));
    if (isLikelyMergedBannerRow(norms)) continue;

    const cargoIdx = norms.findIndex((n, i) =>
      n === 'cargo' || cleanNorms[i] === 'cargo' || matchColumnAlias(n, ['funcao', 'papel'], cleanNorms[i])
    );
    const nomeIdx = norms.findIndex((n, i) =>
      i !== cargoIdx && matchColumnAlias(n, ['participante', 'participantes', 'nome', 'nomes', 'beneficiario'], cleanNorms[i])
    );
    const modoComIdx = norms.findIndex((n, i) => matchColumnAlias(n, ['modo comissao', 'tipo comissao'], cleanNorms[i]));
    const comIdx = norms.findIndex((n, i) =>
      i !== modoComIdx && i !== cargoIdx && (n === 'comissao' || cleanNorms[i] === 'comissao' || matchColumnAlias(n, ['taxa comissao', 'perc vgv', 'comissao %', 'comissao r$'], cleanNorms[i]))
    );
    const modoPremIdx = norms.findIndex((n, i) => matchColumnAlias(n, ['modo premio', 'tipo premio'], cleanNorms[i]));
    const premIdx = norms.findIndex((n, i) =>
      i !== modoPremIdx && i !== cargoIdx && (n === 'premio' || cleanNorms[i] === 'premio' || matchColumnAlias(n, ['taxa premio', 'premio %', 'premio r$'], cleanNorms[i]))
    );
    const percParcIdx = norms.findIndex((n, i) =>
      matchColumnAlias(n, ['perc parcela', 'percentual parcela', 'prioridade', 'deducao parcela'], cleanNorms[i])
    );
    const ocultarIdx = norms.findIndex((n, i) => matchColumnAlias(n, ['ocultar', 'somar na imobiliaria'], cleanNorms[i]));

    if (cargoIdx !== -1 && (comIdx !== -1 || nomeIdx !== -1 || premIdx !== -1)) {
      return {
        headerRowIdx: r,
        cargo: cargoIdx,
        nome: nomeIdx,
        comissao: comIdx,
        modoComissao: modoComIdx,
        premio: premIdx,
        modoPremio: modoPremIdx,
        percParcela: percParcIdx,
        ocultar: ocultarIdx
      };
    }
  }
  return null;
}

function extractMetadataFromGrids(grids: SheetGrid[]): ParsedRateioSpreadsheetResult['metadata'] {
  const metadata: ParsedRateioSpreadsheetResult['metadata'] = {
    empreendimento: '',
    unidade: '',
    torre: '',
    comprador: '',
    formaPagamento: 'PAGADORIA',
    vgvInformado: null,
    comissaoGlobalInformada: null
  };

  for (const grid of grids) {
    for (let r = 0; r < Math.min(grid.rows.length, 25); r++) {
      const row = grid.rows[r];
      const keyNorm = normalizeHeaderKey(row[0]?.value);
      const valCell = row[1];
      const valStr = String(valCell?.value ?? '').trim();
      if (!keyNorm) continue;

      if (keyNorm.startsWith('empreendimento')) {
        if (valStr) metadata.empreendimento = valStr;
      } else if (keyNorm.startsWith('unidade')) {
        if (valStr) metadata.unidade = valStr;
      } else if (keyNorm.startsWith('torre') || keyNorm.startsWith('bloco')) {
        if (valStr) metadata.torre = valStr;
      } else if (keyNorm.startsWith('comprador') || keyNorm.startsWith('cliente')) {
        if (valStr) metadata.comprador = valStr;
      } else if (keyNorm.startsWith('modalidade') || keyNorm.includes('forma de pagamento')) {
        if (valStr) metadata.formaPagamento = parseFormaPagamento(valStr);
      } else if (keyNorm.startsWith('vgv')) {
        const num = parsePtBrNumber(valCell?.value);
        if (num > 0) metadata.vgvInformado = num;
      } else if (keyNorm.includes('comissao global')) {
        const num = parsePercentAwareNumber(valCell?.value, valCell?.numFmt);
        if (num > 0) metadata.comissaoGlobalInformada = num;
      }
    }
  }

  return metadata;
}

export async function buildRateioTemplateWorkbook(): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Sistema de Propostas e Rateio Imobiliário';
  workbook.created = new Date();
  workbook.modified = new Date();

  const headerFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' }
  };
  const subHeaderFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF4F46E5' }
  };
  const labelFill: ExcelJS.Fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF1F5F9' }
  };
  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
  };

  // =========================================================
  // ABA 1: DADOS E PARCELAS
  // =========================================================
  const wsParcelas = workbook.addWorksheet('Dados e Parcelas', {
    views: [{ state: 'frozen', ySplit: 12 }]
  });

  wsParcelas.mergeCells('A1:G1');
  const titleCell = wsParcelas.getCell('A1');
  titleCell.value = 'MODELO DE PLANILHA PARA GERAÇÃO DE RATEIO IMOBILIÁRIO';
  titleCell.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  titleCell.fill = headerFill;
  wsParcelas.getRow(1).height = 28;

  wsParcelas.mergeCells('A2:G2');
  const subCell = wsParcelas.getCell('A2');
  subCell.value = 'Preencha os dados da proposta abaixo e edite ou adicione linhas na tabela de fluxo de parcelas.';
  subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
  subCell.alignment = { horizontal: 'center', vertical: 'middle' };
  wsParcelas.getRow(2).height = 20;

  const metaRows: Array<[string, string | number, string, string?]> = [
    ['Empreendimento', 'Residencial Horizonte', 'Nome do empreendimento (opcional — busca regras cadastradas)'],
    ['Unidade', 'Apto 1204', 'Identificação da unidade ou lote (opcional)'],
    ['Torre / Bloco', 'Torre A', 'Torre, bloco ou quadra (opcional)'],
    ['Comprador', 'João da Silva', 'Nome do comprador principal (opcional)'],
    ['Modalidade', 'PAGADORIA', 'PAGADORIA, NF/REPASSE ou PAGADORIA INCORPORADOR'],
    ['VGV Total (R$)', '', 'Opcional: se em branco, soma automaticamente o fluxo de parcelas'],
    ['Comissão Global (%)', '', 'Opcional: se em branco, soma as taxas da aba Cargos e Comissionados']
  ];

  metaRows.forEach(([label, val, hint], idx) => {
    const rIdx = 3 + idx;
    const row = wsParcelas.getRow(rIdx);
    row.height = 20;

    const cA = row.getCell(1);
    cA.value = label;
    cA.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
    cA.fill = labelFill;
    cA.border = thinBorder;

    const cB = row.getCell(2);
    cB.value = val;
    cB.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
    cB.border = thinBorder;
    if (label === 'VGV Total (R$)') cB.numFmt = '#,##0.00';
    if (label === 'Comissão Global (%)') cB.numFmt = '0.00';
    if (label === 'Modalidade') {
      cB.dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['"PAGADORIA,NF/REPASSE,PAGADORIA INCORPORADOR"']
      };
    }

    wsParcelas.mergeCells(`C${rIdx}:G${rIdx}`);
    const cHint = row.getCell(3);
    cHint.value = hint;
    cHint.font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };
    cHint.alignment = { vertical: 'middle' };
  });

  wsParcelas.mergeCells('A11:G11');
  const fluxoSection = wsParcelas.getCell('A11');
  fluxoSection.value = 'FLUXO DE RECEBÍVEIS (PARCELAS DA PROPOSTA)';
  fluxoSection.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
  fluxoSection.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  fluxoSection.fill = subHeaderFill;
  wsParcelas.getRow(11).height = 24;

  const parcelaHeaders = [
    'Tipo de Parcela',
    'Quantidade',
    'Valor Unitário (R$)',
    '1º Vencimento (DD/MM/AAAA)',
    'Valor Total (R$)',
    'Dedução (Valor ou %)',
    'Tipo Dedução (% ou R$)'
  ];
  const headerRow = wsParcelas.getRow(12);
  headerRow.height = 24;
  parcelaHeaders.forEach((h, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = h;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
    cell.fill = labelFill;
    cell.border = thinBorder;
    cell.alignment = {
      horizontal: i === 1 || i === 3 || i === 6 ? 'center' : i === 0 ? 'left' : 'right',
      vertical: 'middle',
      wrapText: true
    };
  });

  const sampleParcelas: Array<{
    tipo: string;
    qtd: number;
    unit: number;
    venc: string;
    deducao: string | number;
    tipoDed: string;
  }> = [
    { tipo: 'Ato', qtd: 1, unit: 15000, venc: '15/01/2026', deducao: '', tipoDed: '' },
    { tipo: 'Mensal', qtd: 24, unit: 3500, venc: '15/02/2026', deducao: '', tipoDed: '' },
    { tipo: 'Anual', qtd: 2, unit: 20000, venc: '15/12/2026', deducao: '', tipoDed: '' },
    { tipo: 'Financiamento', qtd: 1, unit: 361000, venc: '15/02/2028', deducao: '', tipoDed: '' }
  ];

  const totalParcelaTemplateRows = 25;
  for (let i = 0; i < totalParcelaTemplateRows; i++) {
    const rowNumber = 13 + i;
    const row = wsParcelas.getRow(rowNumber);
    row.height = 20;
    const sample = sampleParcelas[i];

    const cTipo = row.getCell(1);
    const cQtd = row.getCell(2);
    const cUnit = row.getCell(3);
    const cVenc = row.getCell(4);
    const cTotal = row.getCell(5);
    const cDed = row.getCell(6);
    const cTipoDed = row.getCell(7);

    if (sample) {
      cTipo.value = sample.tipo;
      cQtd.value = sample.qtd;
      cUnit.value = sample.unit;
      cVenc.value = sample.venc;
      cTotal.value = { formula: `B${rowNumber}*C${rowNumber}`, result: sample.qtd * sample.unit };
      cDed.value = sample.deducao === '' ? null : sample.deducao;
      cTipoDed.value = sample.tipoDed || null;
    } else {
      cTotal.value = { formula: `IF(AND(B${rowNumber}<>"",C${rowNumber}<>""),B${rowNumber}*C${rowNumber},"")`, result: 0 };
    }

    cQtd.alignment = { horizontal: 'center', vertical: 'middle' };
    cUnit.numFmt = '#,##0.00';
    cTotal.numFmt = '#,##0.00';
    cDed.numFmt = '#,##0.00';
    cVenc.alignment = { horizontal: 'center', vertical: 'middle' };
    cTipoDed.alignment = { horizontal: 'center', vertical: 'middle' };
    cTipoDed.dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"%,R$"']
    };

    [cTipo, cQtd, cUnit, cVenc, cTotal, cDed, cTipoDed].forEach(c => {
      c.font = { name: 'Calibri', size: 10 };
      c.border = thinBorder;
    });
  }

  wsParcelas.columns = [
    { width: 26 },
    { width: 14 },
    { width: 20 },
    { width: 24 },
    { width: 20 },
    { width: 20 },
    { width: 22 }
  ];

  // =========================================================
  // ABA 2: CARGOS E COMISSIONADOS
  // =========================================================
  const wsCargos = workbook.addWorksheet('Cargos e Comissionados', {
    views: [{ state: 'frozen', ySplit: 3 }]
  });

  wsCargos.mergeCells('A1:H1');
  const cTitle = wsCargos.getCell('A1');
  cTitle.value = 'CARGOS, PERCENTUAIS E PARTICIPANTES DO RATEIO';
  cTitle.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  cTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  cTitle.fill = headerFill;
  wsCargos.getRow(1).height = 28;

  wsCargos.mergeCells('A2:H2');
  const cSub = wsCargos.getCell('A2');
  cSub.value = 'Informe a comissão e prêmio por cargo (% sobre VGV ou valor fixo em R$). Separe múltiplos nomes por vírgula.';
  cSub.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
  cSub.alignment = { horizontal: 'center', vertical: 'middle' };
  wsCargos.getRow(2).height = 20;

  const cargoHeaders = [
    'Cargo',
    'Participante(s)',
    'Comissão',
    'Modo Comissão (% ou R$)',
    'Prêmio',
    'Modo Prêmio (% ou R$)',
    'Perc. Parcela (%)',
    'Ocultar (Sim/Não)'
  ];
  const cHeaderRow = wsCargos.getRow(3);
  cHeaderRow.height = 24;
  cargoHeaders.forEach((h, i) => {
    const cell = cHeaderRow.getCell(i + 1);
    cell.value = h;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = subHeaderFill;
    cell.border = thinBorder;
    cell.alignment = {
      horizontal: i <= 1 ? 'left' : 'center',
      vertical: 'middle',
      wrapText: true
    };
  });

  const sampleCargos: Array<{
    role: string;
    name: string;
    comissao: number;
    modoCom: '%' | 'R$';
    premio: number;
    modoPrem: '%' | 'R$';
    percParcela: number;
    ocultar: 'Sim' | 'Não';
  }> = [
    { role: 'Corretor', name: 'Carlos Eduardo', comissao: 2.5, modoCom: '%', premio: 0, modoPrem: '%', percParcela: 0, ocultar: 'Não' },
    { role: 'Gerente', name: 'Ana Paula', comissao: 0.5, modoCom: '%', premio: 0, modoPrem: '%', percParcela: 0, ocultar: 'Não' },
    { role: 'Diretor de Vendas', name: 'Roberto Alves', comissao: 0.2, modoCom: '%', premio: 0, modoPrem: '%', percParcela: 0, ocultar: 'Não' },
    { role: 'Diretor Comercial 1', name: '', comissao: 0.4, modoCom: '%', premio: 0, modoPrem: '%', percParcela: 0, ocultar: 'Não' },
    { role: 'Diretor Comercial 3', name: '', comissao: 0.4, modoCom: '%', premio: 0, modoPrem: '%', percParcela: 0, ocultar: 'Não' },
    { role: 'Jurídico', name: 'Departamento Jurídico', comissao: 0.1, modoCom: '%', premio: 0, modoPrem: '%', percParcela: 100, ocultar: 'Sim' },
    { role: 'Imobiliária', name: 'Rodolfo Jerry Imóveis', comissao: 0.9, modoCom: '%', premio: 0, modoPrem: '%', percParcela: 0, ocultar: 'Não' }
  ];

  for (let i = 0; i < 20; i++) {
    const rowNumber = 4 + i;
    const row = wsCargos.getRow(rowNumber);
    row.height = 20;
    const item = sampleCargos[i];

    const cRole = row.getCell(1);
    const cName = row.getCell(2);
    const cCom = row.getCell(3);
    const cModoCom = row.getCell(4);
    const cPrem = row.getCell(5);
    const cModoPrem = row.getCell(6);
    const cPercParc = row.getCell(7);
    const cOcultar = row.getCell(8);

    if (item) {
      cRole.value = item.role;
      cName.value = item.name;
      cCom.value = item.comissao;
      cModoCom.value = item.modoCom;
      cPrem.value = item.premio;
      cModoPrem.value = item.modoPrem;
      cPercParc.value = item.percParcela;
      cOcultar.value = item.ocultar;
    }

    cCom.numFmt = '#,##0.00';
    cPrem.numFmt = '#,##0.00';
    cPercParc.numFmt = '#,##0.00';
    cModoCom.alignment = { horizontal: 'center', vertical: 'middle' };
    cModoPrem.alignment = { horizontal: 'center', vertical: 'middle' };
    cOcultar.alignment = { horizontal: 'center', vertical: 'middle' };

    cModoCom.dataValidation = { type: 'list', allowBlank: true, formulae: ['"%,R$"'] };
    cModoPrem.dataValidation = { type: 'list', allowBlank: true, formulae: ['"%,R$"'] };
    cOcultar.dataValidation = { type: 'list', allowBlank: true, formulae: ['"Sim,Não"'] };

    [cRole, cName, cCom, cModoCom, cPrem, cModoPrem, cPercParc, cOcultar].forEach(c => {
      c.font = { name: 'Calibri', size: 10 };
      c.border = thinBorder;
    });
  }

  wsCargos.columns = [
    { width: 24 },
    { width: 32 },
    { width: 15 },
    { width: 22 },
    { width: 15 },
    { width: 22 },
    { width: 18 },
    { width: 18 }
  ];

  // =========================================================
  // ABA 3: INSTRUÇÕES
  // =========================================================
  const wsInstrucoes = workbook.addWorksheet('Instruções');
  wsInstrucoes.mergeCells('A1:B1');
  const iTitle = wsInstrucoes.getCell('A1');
  iTitle.value = 'INSTRUÇÕES DE PREENCHIMENTO';
  iTitle.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  iTitle.alignment = { horizontal: 'center', vertical: 'middle' };
  iTitle.fill = headerFill;
  wsInstrucoes.getRow(1).height = 28;

  const instructions: Array<[string, string]> = [
    ['1. Aba Dados e Parcelas', 'Informe os dados básicos da venda (opcionais) e todas as linhas do fluxo de recebíveis (Tipo de Parcela, Quantidade, Valor Unitário e 1º Vencimento no formato DD/MM/AAAA).'],
    ['2. Parcelas Protegidas', 'Parcelas de Financiamento, FGTS, Incorporador Mensal, Bônus Repasse e Bônus Adimplimento são protegidas ou excluídas da base automaticamente conforme regras do sistema.'],
    ['3. Dedução Personalizada', 'Caso alguma parcela tenha limite específico de retenção para comissão, informe o valor ou percentual na coluna "Dedução" e escolha "%" ou "R$" em "Tipo Dedução".'],
    ['4. Aba Cargos e Comissionados', 'Defina cada cargo, os nomes dos participantes separados por vírgula e os valores de Comissão e Prêmio em "%" ou "R$".'],
    ['5. Perc. Parcela (%)', 'Define prioridade fixa sobre a comissão retida em cada parcela (ex.: 100 para liquidar o Jurídico primeiro no Ato). Deixe 0 ou vazio para rateio proporcional.'],
    ['6. Ocultar (Sim/Não)', 'Cargos marcados com "Sim" têm seus valores somados e exibidos agrupados na Imobiliária no relatório final de rateio.'],
    ['7. Formatos Aceitos no Upload', 'Você pode enviar esta planilha .xlsx preenchida ou um arquivo .csv separado por ponto e vírgula (;) contendo as colunas de parcelas.']
  ];

  instructions.forEach(([topic, text], idx) => {
    const row = wsInstrucoes.getRow(3 + idx);
    row.height = 34;
    const c1 = row.getCell(1);
    const c2 = row.getCell(2);
    c1.value = topic;
    c1.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF1E293B' } };
    c1.fill = labelFill;
    c1.border = thinBorder;
    c1.alignment = { vertical: 'middle', wrapText: true };

    c2.value = text;
    c2.font = { name: 'Calibri', size: 10, color: { argb: 'FF334155' } };
    c2.border = thinBorder;
    c2.alignment = { vertical: 'middle', wrapText: true };
  });

  wsInstrucoes.columns = [{ width: 32 }, { width: 92 }];

  return workbook;
}

export async function downloadRateioTemplateXlsx(): Promise<void> {
  const workbook = await buildRateioTemplateWorkbook();
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  const downloadUrl = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = downloadUrl;
  a.download = 'modelo_planilha_rateio.xlsx';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(downloadUrl);
}

const KNOWN_ROLES_NORM = [
  'imobiliaria',
  'corretor',
  'gerente',
  'diretor de vendas',
  'diretor comercial',
  'diretor',
  'juridico',
  'coordenador',
  'supervisor',
  'captador',
  'premio'
];

function parseWebropayBeneficiaryNameRole(
  rawName: string,
  rawCpf: string,
  cargos?: CargoCadastro[]
): { name: string; role: string } {
  const cleanName = rawName.trim();
  const parenMatch = cleanName.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    const parsedName = parenMatch[1].trim();
    const parsedRole = parenMatch[2].trim();
    if (parsedRole) {
      return { name: parsedName, role: parsedRole };
    }
  }

  const dashMatch = cleanName.match(/^([^-]+)\s+-\s+(.+)$/);
  if (dashMatch) {
    const leftNorm = normalizeHeaderKey(dashMatch[1]);
    if (KNOWN_ROLES_NORM.some(r => leftNorm.includes(r))) {
      return { role: dashMatch[1].trim(), name: dashMatch[2].trim() };
    }
  }

  const normFull = normalizeHeaderKey(cleanName);
  if (KNOWN_ROLES_NORM.some(r => normFull === r || normFull.startsWith(r + ' '))) {
    return { role: cleanName, name: '' };
  }

  if (cargos && cargos.length > 0) {
    const cpfDigits = rawCpf.replace(/\D/g, '');
    const matched = cargos.find(c => {
      const cCpf = (c.cpf_cnpj || '').replace(/\D/g, '');
      if (cpfDigits && cCpf && cCpf === cpfDigits) return true;
      const cNome = normalizeHeaderKey(c.nome);
      const cApelido = normalizeHeaderKey(c.apelido);
      return (cNome && cNome === normFull) || (cApelido && cApelido === normFull);
    });
    if (matched?.cargo) {
      return { name: cleanName, role: matched.cargo.trim() };
    }
  }

  return { role: 'Comissionado', name: cleanName };
}

function extractWebropayPagadorInfo(grids: SheetGrid[]): ParsedWebropayPagadorInfo | null {
  let foundAny = false;
  const info: ParsedWebropayPagadorInfo = {
    nome: '',
    email: '',
    cpf: '',
    telefone: '',
    cep: '',
    endereco: '',
    empreendimento: '',
    torre: '',
    unidade: '',
    dataVenda: '',
    valorVenda: 0,
    valorComissao: 0
  };

  for (const grid of grids) {
    for (let r = 0; r < Math.min(grid.rows.length, 40); r++) {
      const row = grid.rows[r];
      const keyNorm = normalizeHeaderKey(row[0]?.value);
      const valCell = row[1];
      const valStr = String(valCell?.value ?? '').trim();
      if (!keyNorm) continue;

      if (keyNorm === 'dados do pagador' || keyNorm.includes('nome razao social')) {
        foundAny = true;
      }

      if (keyNorm.includes('nome razao social') || keyNorm === 'pagador') {
        if (valStr) info.nome = valStr;
        foundAny = true;
      } else if (keyNorm === 'email' || keyNorm === 'e mail') {
        if (valStr) info.email = valStr;
      } else if (keyNorm === 'cpf cnpj' || keyNorm === 'cpf' || keyNorm === 'cnpj') {
        if (valStr && !info.cpf) info.cpf = valStr;
      } else if (keyNorm === 'telefone' || keyNorm === 'celular') {
        if (valStr) info.telefone = valStr;
      } else if (keyNorm === 'cep') {
        if (valStr) info.cep = valStr;
      } else if (keyNorm === 'endereco') {
        if (valStr) info.endereco = valStr;
      } else if (keyNorm.includes('nome do empreendimento') || keyNorm === 'empreendimento') {
        if (valStr) info.empreendimento = valStr;
        foundAny = true;
      } else if (keyNorm.includes('torre unidade') || keyNorm === 'torre/unidade') {
        if (valStr) {
          const parts = valStr.split('/').map(s => s.trim()).filter(Boolean);
          if (parts.length >= 2) {
            info.torre = parts[0].replace(/^torre\s+/i, '').trim();
            info.unidade = parts.slice(1).join(' / ').replace(/^unidade\s+/i, '').trim();
          } else {
            info.unidade = valStr.replace(/^unidade\s+/i, '').trim();
          }
        }
        foundAny = true;
      } else if (keyNorm.includes('data da venda')) {
        const d = normalizeDateBR(valCell?.value);
        if (d) info.dataVenda = d;
      } else if (keyNorm.includes('valor da venda')) {
        const n = parsePtBrNumber(valCell?.value);
        if (n > 0) info.valorVenda = n;
        foundAny = true;
      } else if (keyNorm.includes('valor da comissao')) {
        const n = parsePtBrNumber(valCell?.value);
        if (n > 0) info.valorComissao = n;
        foundAny = true;
      }
    }
  }

  return foundAny ? info : null;
}

function tryParseWebropayWorkbook(
  grids: SheetGrid[],
  options?: {
    existingResult?: ExtractionResult | null;
    cargos?: CargoCadastro[];
  }
): ParsedRateioSpreadsheetResult | null {
  for (const grid of grids) {
    const limit = Math.min(grid.rows.length, 25);
    let headerRowIdx = -1;
    let nameCol = -1;
    let cpfCol = -1;

    for (let r = 0; r < limit; r++) {
      const row = grid.rows[r];
      const norms = row.map(c => normalizeHeaderKey(c.value));
      const foundNameCol = norms.findIndex(n =>
        n.includes('nome do comissionado') || n === 'comissionado' || n === 'beneficiario' || n === 'nome beneficiario'
      );
      if (foundNameCol === -1) continue;

      const foundCpfCol = norms.findIndex((n, idx) => idx !== foundNameCol && (n.includes('cpf') || n.includes('cnpj')));
      const hasInstallments =
        foundCpfCol !== -1 ||
        norms.slice(foundNameCol + 1).some(n => /\d{1,2}\s+\d{1,2}\s+\d{2,4}/.test(n) || n.includes('parcela') || n.includes('dd mm aaaa'));

      if (hasInstallments) {
        headerRowIdx = r;
        nameCol = foundNameCol;
        cpfCol = foundCpfCol;
        break;
      }
    }

    if (headerRowIdx === -1) continue;

    const headerRow = grid.rows[headerRowIdx];
    const aboveRow = headerRowIdx > 0 ? grid.rows[headerRowIdx - 1] : [];
    const startParcelCol = Math.max(nameCol, cpfCol) + 1;

    const installmentCols: Array<{ colIdx: number; label: string; vencimento: string }> = [];
    for (let c = startParcelCol; c < headerRow.length; c++) {
      const hNorm = normalizeHeaderKey(headerRow[c]?.value);
      const aboveNorm = normalizeHeaderKey(aboveRow[c]?.value);

      if (
        hNorm === 'total' ||
        hNorm === 'total geral' ||
        hNorm === 'soma' ||
        aboveNorm === 'total' ||
        aboveNorm === 'total geral' ||
        aboveNorm === 'soma'
      ) {
        continue;
      }

      const rawHeaderVal = String(headerRow[c]?.value ?? '').trim();
      const rawAboveVal = String(aboveRow[c]?.value ?? '').trim();
      const isDatePlaceholder = normalizeHeaderKey(rawHeaderVal) === 'dd mm aaaa';
      let vencimento = isDatePlaceholder ? '' : normalizeDateBR(headerRow[c]?.value);
      if (!vencimento && rawAboveVal && !aboveNorm.startsWith('parcela')) {
        const candidateDate = normalizeDateBR(aboveRow[c]?.value);
        if (/^\d{2}\/\d{2}\/\d{4}$/.test(candidateDate)) {
          vencimento = candidateDate;
        }
      }

      const hasAnyHeaderSignal = Boolean(rawHeaderVal || rawAboveVal);
      if (!hasAnyHeaderSignal) {
        // Verifica se existe algum valor numérico nesta coluna nas linhas de beneficiários
        let hasNumericBelow = false;
        for (let r = headerRowIdx + 1; r < grid.rows.length; r++) {
          if (parsePtBrNumber(grid.rows[r]?.[c]?.value) > 0) {
            hasNumericBelow = true;
            break;
          }
        }
        if (!hasNumericBelow) continue;
      }

      installmentCols.push({
        colIdx: c,
        label: rawAboveVal || `Parcela ${installmentCols.length + 1}`,
        vencimento
      });
    }

    if (installmentCols.length === 0) continue;

    interface RawBeneficiaryRow {
      role: string;
      name: string;
      cpf: string;
      valuesByCol: number[];
      total: number;
    }

    const beneficiaries: RawBeneficiaryRow[] = [];
    const labelCounts = new Map<string, number>();

    for (let r = headerRowIdx + 1; r < grid.rows.length; r++) {
      const row = grid.rows[r];
      const rawName = String(row[nameCol]?.value ?? '').trim();
      const rawCpf = cpfCol !== -1 ? String(row[cpfCol]?.value ?? '').trim() : '';
      const nameNorm = normalizeHeaderKey(rawName);

      if (
        nameNorm === 'total' ||
        nameNorm === 'total geral' ||
        nameNorm === 'totais' ||
        nameNorm === 'soma' ||
        nameNorm === 'subtotal'
      ) {
        break;
      }

      const valuesByCol = installmentCols.map(ic => Number(Math.max(0, parsePtBrNumber(row[ic.colIdx]?.value)).toFixed(2)));
      const rowTotal = Number(valuesByCol.reduce((acc, v) => acc + v, 0).toFixed(2));

      if (!rawName && rowTotal <= 0) continue;

      const parsedIdentity = parseWebropayBeneficiaryNameRole(rawName || 'Participante', rawCpf, options?.cargos);
      let finalRole = parsedIdentity.role;
      const finalName = parsedIdentity.name;

      // Garantir rótulo único no mapa de distribuição caso haja 2 participantes com mesmo papel sem nome
      const baseLabel = finalName ? `${finalRole} - ${finalName}` : finalRole;
      const count = labelCounts.get(baseLabel) || 0;
      labelCounts.set(baseLabel, count + 1);
      if (count > 0 && !finalName) {
        finalRole = `${finalRole} ${count + 1}`;
      }

      beneficiaries.push({
        role: finalRole,
        name: finalName,
        cpf: rawCpf,
        valuesByCol,
        total: rowTotal
      });
    }

    if (beneficiaries.length === 0) continue;

    // Filtrar apenas colunas de parcelas que possuem algum valor positivo (descarta colunas em branco/dd/mm/aaaa de template)
    const activeColIndices = installmentCols
      .map((_, idx) => ({
        idx,
        sum: Number(beneficiaries.reduce((acc, b) => acc + b.valuesByCol[idx], 0).toFixed(2))
      }))
      .filter(c => c.sum > 0);

    if (activeColIndices.length === 0) {
      throw new Error(
        'A planilha no formato Webropay foi reconhecida, mas não possui valores positivos nas colunas de parcelas da aba "Beneficiários".'
      );
    }

    const pagadorInfo = extractWebropayPagadorInfo(grids);
    const warnings: string[] = [];

    const totalMatrixComissao = Number(
      activeColIndices.reduce((acc, c) => acc + c.sum, 0).toFixed(2)
    );

    let vendaTotal = 0;
    if (pagadorInfo && pagadorInfo.valorVenda > 0) {
      vendaTotal = Number(pagadorInfo.valorVenda.toFixed(2));
    } else if (options?.existingResult?.valorTotalProposta && options.existingResult.valorTotalProposta > 0) {
      vendaTotal = Number(options.existingResult.valorTotalProposta.toFixed(2));
      warnings.push(
        `Aba "Pagador" sem Valor da Venda informado: mantido o VGV atual da proposta (${vendaTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}).`
      );
    } else {
      vendaTotal = totalMatrixComissao;
      warnings.push(
        'Valor da Venda não encontrado na aba "Pagador": VGV definido com base no somatório das comissões.'
      );
    }

    if (pagadorInfo && pagadorInfo.valorComissao > 0 && Math.abs(pagadorInfo.valorComissao - totalMatrixComissao) > 0.05) {
      warnings.push(
        `Valor da Comissão na aba "Pagador" (${pagadorInfo.valorComissao.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}) difere da soma da aba "Beneficiários" (${totalMatrixComissao.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}). Foi utilizado o total da matriz de Beneficiários.`
      );
    }

    const baseVendaTotal = Math.max(vendaTotal, totalMatrixComissao);
    const percentualComissao =
      baseVendaTotal > 0 ? Number(((totalMatrixComissao / baseVendaTotal) * 100).toFixed(10)) : 0;

    const payments: PaymentInstallment[] = activeColIndices.map(({ idx, sum }, seqIdx) => {
      const colMeta = installmentCols[idx];
      const vencimento = colMeta.vencimento || pagadorInfo?.dataVenda || '';
      return {
        quantidade: 1,
        tipo: colMeta.label || `Parcela ${seqIdx + 1}`,
        valorUnitario: sum,
        vencimento,
        valorTotal: sum
      };
    });

    const detalhesParcelas: WaterfallInstallmentResult[] = activeColIndices.map(({ idx, sum }, seqIdx) => {
      const colMeta = installmentCols[idx];
      const vencimento = colMeta.vencimento || pagadorInfo?.dataVenda || '';
      const distribuicao: Record<string, number> = {};
      beneficiaries.forEach((b) => {
        const label = b.name ? `${b.role} - ${b.name}` : b.role;
        const val = b.valuesByCol[idx] || 0;
        distribuicao[label] = Number(((distribuicao[label] || 0) + val).toFixed(2));
      });
      return {
        vencimento,
        tipo: colMeta.label || `Parcela ${seqIdx + 1}`,
        valorParcela: sum,
        valorRetido: sum,
        distribuicao
      };
    });

    const saldoIncorporador = Number((baseVendaTotal - totalMatrixComissao).toFixed(2));
    if (saldoIncorporador > 0.01) {
      const lastVenc = payments[payments.length - 1]?.vencimento || pagadorInfo?.dataVenda || '';
      payments.push({
        quantidade: 1,
        tipo: 'Financiamento / Saldo Incorporador',
        valorUnitario: saldoIncorporador,
        vencimento: lastVenc,
        valorTotal: saldoIncorporador
      });
      detalhesParcelas.push({
        vencimento: lastVenc,
        tipo: 'Financiamento / Saldo Incorporador',
        valorParcela: saldoIncorporador,
        valorRetido: 0,
        distribuicao: {}
      });
    }

    const participantes: WaterfallParticipant[] = beneficiaries.map((b) => {
      const pct = baseVendaTotal > 0 ? Number(((b.total / baseVendaTotal) * 100).toFixed(12)) : 0;
      return {
        role: b.role,
        name: b.name,
        percentage: pct,
        comissaoTipo: 'VALOR',
        comissaoValor: b.total,
        taxaPremio: 0,
        premioTipo: 'PERCENTUAL',
        premioValor: 0,
        percentageOnInstallment: 0,
        deduction: 0,
        cap: b.total,
        received: b.total,
        balance: 0,
        hideAndSum: false
      };
    });

    const commissionedParties: CommissionedParty[] = beneficiaries.map((b) => {
      const pct = baseVendaTotal > 0 ? Number(((b.total / baseVendaTotal) * 100).toFixed(12)) : 0;
      return {
        role: b.role,
        name: b.name,
        percentage: pct,
        comissaoTipo: 'VALOR',
        comissaoValor: b.total,
        taxaPremio: 0,
        premioTipo: 'PERCENTUAL',
        premioValor: 0,
        deduction: 0,
        hideAndSum: false
      };
    });

    const directWaterfall: WaterfallResult = {
      vendaTotal: baseVendaTotal,
      comissaoTotal: totalMatrixComissao,
      participantes,
      detalhesParcelas,
      saldoRestanteComissao: 0
    };

    return {
      metadata: {
        empreendimento: pagadorInfo?.empreendimento || '',
        unidade: pagadorInfo?.unidade || '',
        torre: pagadorInfo?.torre || '',
        comprador: pagadorInfo?.nome || '',
        formaPagamento: 'PAGADORIA',
        vgvInformado: baseVendaTotal,
        comissaoGlobalInformada: percentualComissao
      },
      payments,
      commissionedParties,
      hasExplicitCargos: true,
      valorTotalProposta: baseVendaTotal,
      baseVendaTotal,
      percentualComissao,
      warnings,
      pagadorInfo: pagadorInfo || undefined,
      directWaterfall
    };
  }

  return null;
}

export async function parseRateioSpreadsheet(
  file: File,
  options?: {
    existingResult?: ExtractionResult | null;
    existingParties?: CommissionedParty[];
    empreendimentos?: Empreendimento[];
    cargos?: CargoCadastro[];
  }
): Promise<ParsedRateioSpreadsheetResult> {
  const grids = await readFileToGrids(file);
  if (grids.length === 0) {
    throw new Error('A planilha enviada está vazia ou não possui abas legíveis.');
  }

  // 0. Tentar detectar layout Planilha Webropay (Abas Beneficiários + Pagador)
  const webropayParsed = tryParseWebropayWorkbook(grids, {
    existingResult: options?.existingResult,
    cargos: options?.cargos
  });
  if (webropayParsed) {
    return webropayParsed;
  }

  const metadata = extractMetadataFromGrids(grids);
  const warnings: string[] = [];

  // 1. Detectar tabela de Parcelas (testa todos os candidatos em ordem de confiança)
  let payments: PaymentInstallment[] = [];
  for (const grid of grids) {
    const candidates = detectParcelaCandidates(grid.rows);
    for (const map of candidates) {
      const extracted: PaymentInstallment[] = [];
      const candidateWarnings: string[] = [];

      for (let r = map.headerRowIdx + 1; r < grid.rows.length; r++) {
        const row = grid.rows[r];
        const rawTipo = map.tipo !== -1 ? String(row[map.tipo]?.value ?? '').trim() : '';
        const rawQtd = map.quantidade !== -1 ? parsePtBrNumber(row[map.quantidade]?.value) : 1;
        const rawUnit = map.valorUnitario !== -1 ? parsePtBrNumber(row[map.valorUnitario]?.value) : 0;
        const rawTotal = map.valorTotal !== -1 ? parsePtBrNumber(row[map.valorTotal]?.value) : 0;
        const rawVenc = map.vencimento !== -1 ? normalizeDateBR(row[map.vencimento]?.value) : '';

        const rowTipoNorm = normalizeHeaderKey(rawTipo);
        const firstCellNorm = normalizeHeaderKey(row[0]?.value);
        const isSummaryRow =
          rowTipoNorm === 'cargo' ||
          rowTipoNorm === 'total' ||
          rowTipoNorm === 'totais' ||
          rowTipoNorm === 'subtotal' ||
          rowTipoNorm === 'soma' ||
          rowTipoNorm.startsWith('total ') ||
          rowTipoNorm.startsWith('soma ') ||
          rowTipoNorm.startsWith('vgv total') ||
          firstCellNorm === 'total' ||
          firstCellNorm === 'total geral' ||
          firstCellNorm === 'cargo';

        if (isSummaryRow) {
          if (extracted.length > 0) break;
          continue;
        }

        if (!rawTipo && rawUnit <= 0 && rawTotal <= 0) {
          continue;
        }

        const quantidade = rawQtd > 0 ? Math.round(rawQtd) : 1;
        let valorUnitario = rawUnit;
        let valorTotal = rawTotal;

        if (valorTotal <= 0 && valorUnitario > 0) {
          valorTotal = Number((quantidade * valorUnitario).toFixed(2));
        } else if (valorUnitario <= 0 && valorTotal > 0) {
          valorUnitario = Number((valorTotal / quantidade).toFixed(2));
        }

        if (valorTotal <= 0) {
          if (rawTipo) {
            candidateWarnings.push(`Parcela "${rawTipo}" ignorada por estar com valor zerado.`);
          }
          continue;
        }

        const item: PaymentInstallment = {
          quantidade,
          tipo: rawTipo || 'Parcela',
          valorUnitario: Number(valorUnitario.toFixed(2)),
          vencimento: rawVenc,
          valorTotal: Number(valorTotal.toFixed(2))
        };

        if (map.deducao !== -1) {
          const dedCell = row[map.deducao];
          const dedRawStr = String(dedCell?.value ?? '').trim();
          if (dedRawStr !== '') {
            const parsedTipoDed = map.tipoDeducao !== -1 ? parseDeducaoTipo(row[map.tipoDeducao]?.value) : undefined;
            const isPercentCell =
              parsedTipoDed === 'PERCENTUAL' ||
              dedRawStr.includes('%') ||
              Boolean(dedCell?.numFmt && dedCell.numFmt.includes('%'));
            const dedVal = isPercentCell
              ? parsePercentAwareNumber(dedCell?.value, dedCell?.numFmt)
              : parsePtBrNumber(dedCell?.value);

            item.deducao = Number(Math.max(0, dedVal).toFixed(2));
            item.tipoDeducao = parsedTipoDed || (isPercentCell ? 'PERCENTUAL' : 'VALOR');
          }
        }

        extracted.push(item);
      }

      if (extracted.length > 0) {
        payments = extracted;
        warnings.push(...candidateWarnings);
        break;
      }
    }

    if (payments.length > 0) {
      break;
    }
  }

  if (payments.length === 0) {
    const sheetsSummary = grids.map(g => `"${g.name}" (${g.rows.length} linhas)`).join(', ');
    throw new Error(
      `Nenhuma parcela válida foi encontrada na planilha (${sheetsSummary}). Utilize a Planilha Modelo com as colunas "Tipo de Parcela", "Quantidade", "Valor Unitário", "1º Vencimento" e "Valor Total".`
    );
  }

  const sumAllParcelas = payments.reduce((acc, p) => acc + (Number(p.valorTotal) || 0), 0);
  const sumExcluded = payments
    .filter(p => isExcludedFromCommissionBase(p.tipo))
    .reduce((acc, p) => acc + (Number(p.valorTotal) || 0), 0);

  const valorTotalProposta =
    metadata.vgvInformado && metadata.vgvInformado > 0
      ? Number(metadata.vgvInformado.toFixed(2))
      : Number(sumAllParcelas.toFixed(2));

  const baseVendaTotal = Math.max(
    0,
    Number(((sumAllParcelas > 0 ? sumAllParcelas : valorTotalProposta) - sumExcluded).toFixed(2))
  );

  // 2. Detectar tabela de Cargos e Comissionados
  let parsedCargos: CommissionedParty[] = [];
  for (const grid of grids) {
    const map = detectCargoHeader(grid.rows);
    if (!map) continue;

    const extracted: CommissionedParty[] = [];
    for (let r = map.headerRowIdx + 1; r < grid.rows.length; r++) {
      const row = grid.rows[r];
      const role = String(row[map.cargo]?.value ?? '').trim();
      const name = map.nome !== -1 ? String(row[map.nome]?.value ?? '').trim() : '';

      if (!role && !name) continue;
      if (normalizeHeaderKey(role).startsWith('total')) break;

      const modoComissao =
        map.modoComissao !== -1 && String(row[map.modoComissao]?.value ?? '').trim()
          ? parseMode(row[map.modoComissao]?.value)
          : String(row[map.comissao]?.value ?? '').includes('R$')
            ? 'VALOR'
            : 'PERCENTUAL';

      const comCell = map.comissao !== -1 ? row[map.comissao] : undefined;
      const rawComVal = comCell
        ? modoComissao === 'VALOR'
          ? parsePtBrNumber(comCell.value)
          : parsePercentAwareNumber(comCell.value, comCell.numFmt)
        : 0;

      const comissaoValor =
        modoComissao === 'VALOR'
          ? Number(Math.max(0, rawComVal).toFixed(2))
          : baseVendaTotal > 0
            ? Number(((Math.max(0, rawComVal) / 100) * baseVendaTotal).toFixed(2))
            : 0;

      const percentage =
        modoComissao === 'VALOR'
          ? baseVendaTotal > 0
            ? Number(((Math.max(0, rawComVal) / baseVendaTotal) * 100).toFixed(12))
            : 0
          : Number(Math.max(0, rawComVal).toFixed(12));

      const modoPremio =
        map.modoPremio !== -1 && String(row[map.modoPremio]?.value ?? '').trim()
          ? parseMode(row[map.modoPremio]?.value)
          : String(row[map.premio]?.value ?? '').includes('R$')
            ? 'VALOR'
            : 'PERCENTUAL';

      const premCell = map.premio !== -1 ? row[map.premio] : undefined;
      const rawPremVal = premCell
        ? modoPremio === 'VALOR'
          ? parsePtBrNumber(premCell.value)
          : parsePercentAwareNumber(premCell.value, premCell.numFmt)
        : 0;

      const premioValor =
        modoPremio === 'VALOR'
          ? Number(Math.max(0, rawPremVal).toFixed(2))
          : baseVendaTotal > 0
            ? Number(((Math.max(0, rawPremVal) / 100) * baseVendaTotal).toFixed(2))
            : 0;

      const taxaPremio =
        modoPremio === 'VALOR'
          ? baseVendaTotal > 0
            ? Number(((Math.max(0, rawPremVal) / baseVendaTotal) * 100).toFixed(12))
            : 0
          : Number(Math.max(0, rawPremVal).toFixed(12));

      const percParcelaCell = map.percParcela !== -1 ? row[map.percParcela] : undefined;
      const deduction = percParcelaCell
        ? Number(Math.max(0, parsePercentAwareNumber(percParcelaCell.value, percParcelaCell.numFmt)).toFixed(4))
        : 0;

      const hideAndSum = map.ocultar !== -1 ? parseBooleanSimNao(row[map.ocultar]?.value) : false;

      extracted.push({
        role: role || 'Participante',
        name,
        percentage,
        comissaoTipo: modoComissao,
        comissaoValor,
        taxaPremio,
        premioTipo: modoPremio,
        premioValor,
        deduction,
        hideAndSum
      });
    }

    if (extracted.length > 0) {
      parsedCargos = extracted;
      break;
    }
  }

  let commissionedParties = parsedCargos;
  const hasExplicitCargos = parsedCargos.length > 0;

  if (!hasExplicitCargos) {
    // Tenta herdar do empreendimento informado se encontrado
    const empMatch = metadata.empreendimento
      ? options?.empreendimentos?.find(
          e => normalizeHeaderKey(e.nome) === normalizeHeaderKey(metadata.empreendimento)
        )
      : undefined;

    if (empMatch?.modelo_rateio && empMatch.modelo_rateio.length > 0) {
      commissionedParties = empMatch.modelo_rateio.map(m => {
        const comTipo = m.comissao_tipo === 'VALOR' ? 'VALOR' : 'PERCENTUAL';
        const premTipo = m.premio_tipo === 'VALOR' ? 'VALOR' : 'PERCENTUAL';
        const comVal = Number(m.valor_comissao) || 0;
        const premVal = Number(m.valor_premio) || 0;
        const pct =
          comTipo === 'VALOR' && baseVendaTotal > 0
            ? Number(((comVal / baseVendaTotal) * 100).toFixed(12))
            : Number(m.taxa_comissao) || 0;
        const premioPct =
          premTipo === 'VALOR' && baseVendaTotal > 0
            ? Number(((premVal / baseVendaTotal) * 100).toFixed(12))
            : Number(m.taxa_premio) || 0;

        return {
          role: m.cargo || '',
          name: m.nome || '',
          percentage: pct,
          comissaoTipo: comTipo,
          comissaoValor: comTipo === 'VALOR' ? comVal : Number(((pct / 100) * baseVendaTotal).toFixed(2)),
          taxaPremio: premioPct,
          premioTipo: premTipo,
          premioValor: premTipo === 'VALOR' ? premVal : Number(((premioPct / 100) * baseVendaTotal).toFixed(2)),
          deduction: 0,
          hideAndSum: false
        };
      });
      warnings.push(
        `Aba de cargos vazia: aplicado o modelo de rateio cadastrado no empreendimento "${empMatch.nome}".`
      );
    } else if (options?.existingParties && options.existingParties.length > 0) {
      commissionedParties = options.existingParties.map(p => ({ ...p }));
      warnings.push('Aba de cargos não informada na planilha: mantidos os cargos atuais da proposta.');
    } else {
      commissionedParties = DEFAULT_FALLBACK_PARTIES.map(p => ({ ...p }));
      warnings.push('Aba de cargos não informada: aplicado o rateio padrão inicial (5,00%).');
    }
  }

  const sumCargosRate = commissionedParties.reduce(
    (acc, p) => acc + (Number(p.percentage) || 0) + (Number(p.taxaPremio) || 0),
    0
  );

  const percentualComissao =
    metadata.comissaoGlobalInformada && metadata.comissaoGlobalInformada > 0
      ? Number(metadata.comissaoGlobalInformada.toFixed(10))
      : Number(sumCargosRate.toFixed(10));

  if (
    metadata.comissaoGlobalInformada &&
    metadata.comissaoGlobalInformada > 0 &&
    Math.abs(metadata.comissaoGlobalInformada - sumCargosRate) > 0.01
  ) {
    warnings.push(
      `Comissão Global informada (${metadata.comissaoGlobalInformada.toFixed(2)}%) difere da soma dos cargos (${sumCargosRate.toFixed(2)}%).`
    );
  }

  return {
    metadata,
    payments,
    commissionedParties,
    hasExplicitCargos,
    valorTotalProposta,
    baseVendaTotal,
    percentualComissao,
    warnings
  };
}

export interface AlignedProposalRateioResult {
  waterfall: WaterfallResult;
  commissionedParties: CommissionedParty[];
  percentualComissao: number;
  warnings: string[];
}

/**
 * Alinha um rateio importado (ex.: Planilha Webropay) ao fluxo existente da proposta
 * sem alterar valores brutos, tipos, quantidades ou vencimentos da proposta.
 * Atualiza exclusivamente o rateio (participantes e distribuição) e a retenção/dedução por parcela.
 */
export function alignWebropayToExistingProposal(
  directWaterfall: WaterfallResult,
  importedParties: CommissionedParty[],
  simFluxo: CommissionResult['fluxo'],
  baseVendaTotal: number
): AlignedProposalRateioResult {
  const warnings: string[] = [];
  const activeDetails = directWaterfall.detalhesParcelas.filter(d => Number(d.valorRetido) > 0);
  const usedFluxoIndices = new Set<number>();
  const matchedByFluxoIdx = new Map<number, WaterfallInstallmentResult>();
  const unmatchedExtras: WaterfallInstallmentResult[] = [];
  let lastMatchedIdx = -1;

  const scoreCandidate = (f: CommissionResult['fluxo'][number], retido: number): number => {
    let score = 0;
    if (f.tipo_fluxo === 'ELEGÍVEL') score += 4;
    else if (!isExcludedFromCommissionBase(f.tipo)) score += 2;
    if ((f.valorTotal || 0) >= retido - 0.01) score += 2;
    return score;
  };

  for (const sheetRow of activeDetails) {
    const sheetDateNorm = normalizeDateBR(sheetRow.vencimento);
    let chosenIdx = -1;
    let bestScore = -1;

    // 1. Priorizar correspondência exata pela data de vencimento da parcela da proposta
    if (sheetDateNorm) {
      for (let i = 0; i < simFluxo.length; i++) {
        if (usedFluxoIndices.has(i)) continue;
        const fDateNorm = normalizeDateBR(simFluxo[i].vencimento);
        if (fDateNorm && fDateNorm === sheetDateNorm) {
          const s = scoreCandidate(simFluxo[i], sheetRow.valorRetido);
          if (s > bestScore) {
            bestScore = s;
            chosenIdx = i;
          }
        }
      }
    }

    // 2. Fallback cronológico para a próxima parcela disponível no fluxo da proposta
    if (chosenIdx === -1) {
      let bestEligibleForward = -1;
      let bestEligibleForwardScore = -1;
      let bestAny = -1;
      let bestAnyScore = -1;

      for (let offset = 0; offset < simFluxo.length; offset++) {
        const i = (lastMatchedIdx + 1 + offset) % simFluxo.length;
        if (usedFluxoIndices.has(i)) continue;
        const f = simFluxo[i];
        const s = scoreCandidate(f, sheetRow.valorRetido);
        const isForward = i > lastMatchedIdx;

        if (isForward && s > bestEligibleForwardScore) {
          bestEligibleForwardScore = s;
          bestEligibleForward = i;
        }
        if (s > bestAnyScore) {
          bestAnyScore = s;
          bestAny = i;
        }
      }

      chosenIdx = bestEligibleForward !== -1 ? bestEligibleForward : bestAny;
    }

    if (chosenIdx !== -1) {
      usedFluxoIndices.add(chosenIdx);
      matchedByFluxoIdx.set(chosenIdx, sheetRow);
      lastMatchedIdx = Math.max(lastMatchedIdx, chosenIdx);

      const f = simFluxo[chosenIdx];
      if (sheetRow.valorRetido > (f.valorTotal || 0) + 0.01) {
        warnings.push(
          `Parcela de ${f.vencimento || sheetRow.vencimento} (${f.tipo}): retenção da planilha (${sheetRow.valorRetido.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}) excede o valor bruto da parcela da proposta (${(f.valorTotal || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}).`
        );
      }
    } else {
      unmatchedExtras.push(sheetRow);
    }
  }

  const alignedDetalhesParcelas: WaterfallInstallmentResult[] = simFluxo.map((f, idx) => {
    const matched = matchedByFluxoIdx.get(idx);
    return {
      vencimento: f.vencimento,
      tipo: f.tipo,
      valorParcela: Number((f.valorTotal || 0).toFixed(2)),
      valorRetido: matched ? Number(Number(matched.valorRetido || 0).toFixed(2)) : 0,
      distribuicao: matched ? { ...(matched.distribuicao || {}) } : {}
    };
  });

  if (unmatchedExtras.length > 0) {
    warnings.push(
      `A planilha possui ${unmatchedExtras.length} coluna(s) de comissão além do número de parcelas da proposta; as excedentes foram preservadas no final da matriz de rateio.`
    );
    unmatchedExtras.forEach(extra => {
      alignedDetalhesParcelas.push({
        vencimento: extra.vencimento,
        tipo: extra.tipo,
        valorParcela: Number((extra.valorParcela || 0).toFixed(2)),
        valorRetido: Number((extra.valorRetido || 0).toFixed(2)),
        distribuicao: { ...(extra.distribuicao || {}) }
      });
    });
  }

  const effectiveBase = baseVendaTotal > 0 ? baseVendaTotal : directWaterfall.vendaTotal;
  const alignedParticipantes: WaterfallParticipant[] = directWaterfall.participantes.map(p => ({
    ...p,
    percentage: effectiveBase > 0 ? Number(((p.received / effectiveBase) * 100).toFixed(12)) : p.percentage
  }));

  const alignedCommissionedParties: CommissionedParty[] = importedParties.map(p => {
    const val = p.comissaoValor || 0;
    return {
      ...p,
      percentage: effectiveBase > 0 ? Number(((val / effectiveBase) * 100).toFixed(12)) : p.percentage
    };
  });

  const percentualComissao =
    effectiveBase > 0
      ? Number(((directWaterfall.comissaoTotal / effectiveBase) * 100).toFixed(10))
      : 0;

  return {
    waterfall: {
      vendaTotal: effectiveBase,
      comissaoTotal: directWaterfall.comissaoTotal,
      participantes: alignedParticipantes,
      detalhesParcelas: alignedDetalhesParcelas,
      saldoRestanteComissao: directWaterfall.saldoRestanteComissao
    },
    commissionedParties: alignedCommissionedParties,
    percentualComissao,
    warnings
  };
}

/**
 * Sobrepõe exclusivamente as deduções explícitas informadas numa Planilha Modelo/CSV
 * sobre o fluxo da proposta atual, sem alterar valores brutos, quantidades, tipos ou datas da proposta.
 */
export function overlayTabularDeductionsOnFluxo(
  sheetPayments: PaymentInstallment[],
  simFluxo: CommissionResult['fluxo'],
  typeConfigs?: InstallmentTypeConfig[]
): { fluxo: CommissionResult['fluxo']; matchedDeductionsCount: number } {
  const hasExplicitSheetDeductions = sheetPayments.some(
    p => p.deducao !== undefined && p.deducao !== null && String(p.deducao).trim() !== ''
  );
  if (!hasExplicitSheetDeductions) {
    return { fluxo: simFluxo, matchedDeductionsCount: 0 };
  }

  const expandedSheet = processarProposta(sheetPayments, 0, undefined, typeConfigs, 'PAGADORIA').fluxo;
  const usedSheetIdx = new Set<number>();
  let matchedDeductionsCount = 0;

  const updatedFluxo = simFluxo.map((f, idx) => {
    const fDate = normalizeDateBR(f.vencimento);
    const fType = normalizeHeaderKey(f.tipo);

    let sheetIdx = expandedSheet.findIndex((s, sIdx) =>
      !usedSheetIdx.has(sIdx) &&
      fDate &&
      normalizeDateBR(s.vencimento) === fDate &&
      normalizeHeaderKey(s.tipo) === fType
    );

    if (sheetIdx === -1 && fDate) {
      sheetIdx = expandedSheet.findIndex((s, sIdx) =>
        !usedSheetIdx.has(sIdx) && normalizeDateBR(s.vencimento) === fDate
      );
    }

    if (sheetIdx === -1 && idx < expandedSheet.length && !usedSheetIdx.has(idx)) {
      sheetIdx = idx;
    }

    if (sheetIdx !== -1) {
      usedSheetIdx.add(sheetIdx);
      const sheetItem = expandedSheet[sheetIdx];
      if (
        sheetItem.deducao !== undefined &&
        sheetItem.deducao !== null &&
        String(sheetItem.deducao).trim() !== ''
      ) {
        matchedDeductionsCount += 1;
        return {
          ...f,
          deducao: sheetItem.deducao,
          tipoDeducao: sheetItem.tipoDeducao || 'VALOR'
        };
      }
    }

    return f;
  });

  return { fluxo: updatedFluxo, matchedDeductionsCount };
}
