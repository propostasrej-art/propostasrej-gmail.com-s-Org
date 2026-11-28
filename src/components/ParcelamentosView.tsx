import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Calendar,
  Search,
  Download,
  Printer,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Building2,
  FileText,
  Workflow,
  Plus,
  Trash2,
  Calculator,
  ChevronDown,
  ChevronUp,
  Coins,
  Filter,
  ArrowLeft,
  ArrowRight,
  CalendarPlus,
  X,
  Upload,
  FileSpreadsheet,
  User
} from 'lucide-react';
import {
  SavedExtraction,
  Empreendimento,
  InstallmentTypeConfig,
  PaymentInstallment,
  ParcelamentoPaymentStatus,
  FormaPagamentoComissao,
  CustomerData,
  AddressData
} from '../types';
import {
  processarProposta,
  aplicarDeducaoRateioAoFluxo,
  isNfRepasseFormaPagamento
} from '../lib/commissionCalculator';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { obterRateioConsolidado } from '../lib/waterfallCalculator';

interface PrintReportPayload {
  title: string;
  subtitle: string;
  filenameBase: string;
  generatedAt: string;
  meta: Array<{ label: string; value: string }>;
  clientSections?: Array<{
    heading: string;
    fields: Array<{ label: string; value: string }>;
  }>;
  kpis: Array<{
    label: string;
    value: string;
    note?: string;
    tone?: 'amber' | 'emerald' | 'indigo' | 'red';
  }>;
  columns: Array<{ header: string; align?: 'left' | 'right' | 'center' }>;
  rows: string[][];
  footerRow?: string[];
  emptyMessage?: string;
}

const escapeHtml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const formatAddressLine = (addr?: AddressData | null): string => {
  if (!addr) return '';
  const streetPart = [addr.logradouro, addr.numero].filter(Boolean).join(', ');
  const compPart = addr.complemento ? ` - ${addr.complemento}` : '';
  const bairroPart = addr.bairro ? `, ${addr.bairro}` : '';
  const cityState = [addr.cidade, addr.estado].filter(Boolean).join('/');
  const cityPart = cityState ? ` - ${cityState}` : '';
  const cepPart = addr.cep ? ` (CEP: ${addr.cep})` : '';
  return `${streetPart}${compPart}${bairroPart}${cityPart}${cepPart}`.trim();
};

const buildClientSections = (
  customers: CustomerData[],
  fallbackAddress?: AddressData | null,
  fallbackName?: string
): Array<{ heading: string; fields: Array<{ label: string; value: string }> }> => {
  const list: CustomerData[] =
    customers.length > 0
      ? customers
      : [
          {
            nome: fallbackName || 'Comprador não informado',
            cpf: '',
            telefone: '',
            email: '',
            dataNascimento: '',
            rgNumero: '',
            rgOrgao: '',
            rgDataExpedicao: '',
            estadoCivil: '',
            profissao: '',
            naturalidade: '',
            nacionalidade: ''
          }
        ];

  return list.map((c, idx) => {
    const addr =
      c.address && (c.address.logradouro || c.address.cep || c.address.cidade)
        ? c.address
        : fallbackAddress;
    const rgParts = [
      c.rgNumero,
      c.rgOrgao ? `(${c.rgOrgao})` : '',
      c.rgDataExpedicao ? `Exp. ${c.rgDataExpedicao}` : ''
    ]
      .filter(Boolean)
      .join(' ');
    const natParts = [c.naturalidade, c.nacionalidade].filter(Boolean).join(' / ');
    const enderecoStr = formatAddressLine(addr);

    return {
      heading:
        list.length > 1
          ? `Dados do Cadastro do Cliente (${idx + 1}º Comprador)`
          : 'Dados do Cadastro do Cliente',
      fields: [
        { label: 'Nome Completo', value: c.nome || fallbackName || '-' },
        { label: 'CPF', value: c.cpf || '-' },
        { label: 'RG', value: rgParts || '-' },
        { label: 'Telefone', value: c.telefone || '-' },
        { label: 'E-mail', value: c.email || '-' },
        { label: 'Data de Nascimento', value: c.dataNascimento || '-' },
        { label: 'Estado Civil', value: c.estadoCivil || '-' },
        { label: 'Profissão', value: c.profissao || '-' },
        { label: 'Naturalidade / Nacionalidade', value: natParts || '-' },
        { label: 'Endereço', value: enderecoStr || '-' }
      ]
    };
  });
};

export interface ParcelamentoRecord {
  id: string;
  sourceExtractionId?: string;
  isDirectCommissionPlan?: boolean;
  empreendimento: string;
  unidade: string;
  torre: string;
  comprador: string;
  customers?: CustomerData[];
  address?: AddressData;
  valorTotalProposta: number;
  valorTotalComissao?: number;
  percentualComissao: number;
  forma_pagamento_comissao?: FormaPagamentoComissao;
  manual_waterfall?: any;
  payments: PaymentInstallment[];
  parcelamentos_pagos?: Record<string, ParcelamentoPaymentStatus>;
  created_at: string;
}

interface ParcelamentosViewProps {
  savedExtractions: SavedExtraction[];
  empreendimentos: Empreendimento[];
  installmentConfigs: InstallmentTypeConfig[];
  onOpenExtraction: (ext: SavedExtraction) => void;
  onOpenRateio: (ext: SavedExtraction) => void;
  onCreateProposalFromSimulator: (payload: {
    empreendimento: string;
    unidade: string;
    torre: string;
    comprador: string;
    valorTotalProposta: number;
    percentualComissao: number;
    payments: PaymentInstallment[];
  }) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

interface CommissionInstallmentRow {
  key: string;
  installmentKey: string;
  recordId: string;
  record: ParcelamentoRecord;
  empreendimento: string;
  unidade: string;
  torre: string;
  comprador: string;
  numeroParcela: number;
  totalParcelasComissao: number;
  tipo: string;
  vencimento: string;
  vencimentoDate: Date | null;
  mesAno: string;
  valorComissao: number;
  saldoRestante: number;
  pago: boolean;
  dataPagamento?: string;
  atrasada: boolean;
  venceEmBreve: boolean;
}

interface ParcelamentoCommissionSummary {
  record: ParcelamentoRecord;
  empreendimento: string;
  unidade: string;
  torre: string;
  comprador: string;
  customers: CustomerData[];
  address: AddressData | null;
  primaryCustomer: CustomerData | null;
  formattedAddress: string;
  percentualComissao: number;
  valorTotalProposta: number;
  comissaoTotal: number;
  comissaoAlocada: number;
  saldoNaoAlocado: number;
  isViavel: boolean;
  rows: CommissionInstallmentRow[];
  totalParcelas: number;
  parcelasPagas: number;
  parcelasAtrasadas: number;
  valorComissaoPaga: number;
  valorComissaoEmAberto: number;
  proximoVencimento: string | null;
}

const STORAGE_KEY = 'rj_parcelamentos_items';

const formatBRL = (val: number) =>
  Number(val || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const parseDateBR = (dateStr?: string): Date | null => {
  if (!dateStr) return null;
  const trimmed = String(dateStr).trim();
  const brMatch = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (brMatch) {
    const d = new Date(Number(brMatch[3]), Number(brMatch[2]) - 1, Number(brMatch[1]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const d = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
};

const getTodayBR = () => {
  const now = new Date();
  const d = String(now.getDate()).padStart(2, '0');
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const y = now.getFullYear();
  return `${d}/${m}/${y}`;
};

const addMonthsFormatted = (baseDateStr: string, monthsToAdd: number): string => {
  const base = parseDateBR(baseDateStr);
  if (!base) return baseDateStr || '-';
  const d = new Date(base.getFullYear(), base.getMonth() + monthsToAdd, base.getDate());
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

const getPeriodicityMonths = (tipo: string, configs: InstallmentTypeConfig[]): number => {
  const lower = (tipo || '').toLowerCase();
  const matched = configs.find((c) => c.descricao && lower.includes(c.descricao.toLowerCase()));
  if (matched && matched.periodicidade > 0) return matched.periodicidade;
  if (lower.includes('anual')) return 12;
  if (lower.includes('semestral')) return 6;
  if (lower.includes('trimestral')) return 3;
  if (lower.includes('bimestral')) return 2;
  return 1;
};

const getMesAnoKey = (date: Date | null): string => {
  if (!date) return 'Sem data';
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${m}/${date.getFullYear()}`;
};

const expandDirectCommissionSeries = (
  series: PaymentInstallment[],
  configs: InstallmentTypeConfig[]
): Array<{ tipo: string; vencimento: string; valorComissao: number }> => {
  const items: Array<{ tipo: string; vencimento: string; valorComissao: number }> = [];
  series.forEach((p) => {
    const qty = Math.max(1, Number(p.quantidade) || 1);
    const unitVal = Number((Number(p.valorUnitario) || 0).toFixed(2));
    if (unitVal <= 0) return;
    const step = getPeriodicityMonths(p.tipo || '', configs);
    for (let i = 0; i < qty; i++) {
      items.push({
        tipo: p.tipo?.trim() || 'Comissão',
        vencimento: i === 0 ? (p.vencimento || '-') : addMonthsFormatted(p.vencimento || '', i * step),
        valorComissao: unitVal
      });
    }
  });
  items.sort((a, b) => {
    const da = parseDateBR(a.vencimento);
    const db = parseDateBR(b.vencimento);
    if (da && db) return da.getTime() - db.getTime();
    if (da) return -1;
    if (db) return 1;
    return 0;
  });
  return items;
};

export const ParcelamentosView: React.FC<ParcelamentosViewProps> = ({
  savedExtractions,
  empreendimentos,
  installmentConfigs,
  onOpenExtraction,
  onOpenRateio,
  onCreateProposalFromSimulator,
  showToast
}) => {
  const [records, setRecords] = useState<ParcelamentoRecord[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });

  const [subTab, setSubTab] = useState<'propostas' | 'agenda' | 'relatorio' | 'simulador'>('propostas');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedEmpreendimento, setSelectedEmpreendimento] = useState('TODOS');
  const [statusFilter, setStatusFilter] = useState<'TODOS' | 'PENDENTES' | 'PAGAS' | 'ATRASADAS'>('TODOS');
  const [periodFilter, setPeriodFilter] = useState<string>('TODOS');
  const [typeFilter, setTypeFilter] = useState<string>('TODOS');
  const [expandedRecordId, setExpandedRecordId] = useState<string | null>(null);
  const [overdueReportRecordId, setOverdueReportRecordId] = useState<string | null>(null);
  const [printPreview, setPrintPreview] = useState<PrintReportPayload | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [importSearchQuery, setImportSearchQuery] = useState('');
  const [isImportDropdownOpen, setIsImportDropdownOpen] = useState(false);
  const importSearchRef = useRef<HTMLInputElement>(null);
  const importContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (importContainerRef.current && !importContainerRef.current.contains(e.target as Node)) {
        setIsImportDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Commission Simulator states (starts completely empty)
  const [simEmpreendimento, setSimEmpreendimento] = useState('');
  const [simUnidade, setSimUnidade] = useState('');
  const [simTorre, setSimTorre] = useState('');
  const [simComprador, setSimComprador] = useState('');
  const [simValorImovel, setSimValorImovel] = useState<number>(0);
  const [simPercentualComissao, setSimPercentualComissao] = useState<number>(5);
  const [simValorComissaoAlvo, setSimValorComissaoAlvo] = useState<number>(0);
  const [simPayments, setSimPayments] = useState<PaymentInstallment[]>([]);

  const persistRecords = (next: ParcelamentoRecord[]) => {
    setRecords(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const todayStart = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  const next30Days = useMemo(() => {
    const d = new Date(todayStart);
    d.setDate(d.getDate() + 30);
    return d;
  }, [todayStart]);

  const next7Days = useMemo(() => {
    const d = new Date(todayStart);
    d.setDate(d.getDate() + 7);
    return d;
  }, [todayStart]);

  // Compute strictly COMMISSION installments (valorComissao > 0) for each record
  const { proposalSummaries, allRows } = useMemo(() => {
    const summaries: ParcelamentoCommissionSummary[] = [];
    const flattened: CommissionInstallmentRow[] = [];

    records.forEach((rec) => {
      const empName = rec.empreendimento || 'Sem Empreendimento';
      const empObj = empreendimentos.find(
        (e) => e.nome?.toLowerCase().trim() === empName.toLowerCase().trim()
      );
      const perc = Number(rec.percentualComissao ?? 5) || 5;
      const payments = Array.isArray(rec.payments) ? rec.payments : [];
      const paidMap: Record<string, ParcelamentoPaymentStatus> = rec.parcelamentos_pagos || {};
      const comprador = rec.comprador || 'Comprador não informado';
      const unidade = rec.unidade || '-';
      const torre = rec.torre || '';

      const linkedExtraction = rec.sourceExtractionId
        ? savedExtractions.find((e) => e.id === rec.sourceExtractionId)
        : savedExtractions.find(
            (e) =>
              (e.property?.empreendimento || '').trim().toLowerCase() === empName.trim().toLowerCase() &&
              (e.property?.unidade || '').trim().toLowerCase() === unidade.trim().toLowerCase()
          );
      const clientCustomers: CustomerData[] =
        linkedExtraction?.customers && linkedExtraction.customers.length > 0
          ? linkedExtraction.customers
          : Array.isArray(rec.customers) && rec.customers.length > 0
            ? rec.customers
            : [];
      const clientAddress: AddressData | null =
        linkedExtraction?.address || clientCustomers[0]?.address || rec.address || null;
      const primaryCustomer = clientCustomers[0] || null;
      const formattedAddress = formatAddressLine(clientAddress);

      let rawCommissionItems: Array<{ tipo: string; vencimento: string; valorComissao: number }> = [];
      let comissaoTotal = 0;

      if (rec.isDirectCommissionPlan) {
        rawCommissionItems = expandDirectCommissionSeries(payments, installmentConfigs);
        const somaDireta = Number(rawCommissionItems.reduce((acc, i) => acc + i.valorComissao, 0).toFixed(2));
        comissaoTotal = Number(rec.valorTotalComissao || somaDireta || 0);
      } else {
        const isNfRepasse = isNfRepasseFormaPagamento(rec.forma_pagamento_comissao);
        const sim = processarProposta(
          payments,
          perc,
          empObj?.regras_comissao,
          installmentConfigs,
          rec.forma_pagamento_comissao,
          rec.valorTotalProposta
        );

        let fluxoFinal = sim.fluxo;
        let usedManualWaterfall = false;

        if (rec.manual_waterfall) {
          try {
            const consolidated = obterRateioConsolidado(rec.manual_waterfall);
            if (
              consolidated &&
              Array.isArray(consolidated.detalhesParcelas) &&
              consolidated.detalhesParcelas.length > 0 &&
              (!isNfRepasse || consolidated.detalhesParcelas.length === 1)
            ) {
              if (isNfRepasse) {
                rawCommissionItems = consolidated.detalhesParcelas
                  .filter((dp) => Number(dp.valorRetido || 0) > 0)
                  .map((dp) => ({
                    tipo: dp.tipo || 'NF/Repasse (Comissão)',
                    vencimento: dp.vencimento || '-',
                    valorComissao: Number(Number(dp.valorRetido || 0).toFixed(2))
                  }));
                comissaoTotal = Number(consolidated.comissaoTotal || sim.comissaoTotal || 0);
                usedManualWaterfall = true;
              } else {
                fluxoFinal = aplicarDeducaoRateioAoFluxo(
                  sim.fluxo,
                  consolidated.detalhesParcelas,
                  rec.forma_pagamento_comissao
                );
                comissaoTotal = Number(consolidated.comissaoTotal || sim.comissaoTotal || 0);
                usedManualWaterfall = true;
              }
            }
          } catch {
            // fallback to sim.fluxo
          }
        }

        if (!usedManualWaterfall || !isNfRepasse) {
          if (!usedManualWaterfall) {
            comissaoTotal = Number(sim.comissaoTotal || 0);
          }
          // Restrict strictly to installments with commission > 0
          rawCommissionItems = fluxoFinal
            .map((item) => {
              const bruto = Number((item.valorTotal || 0).toFixed(2));
              const liq = Number((item.valorLiquido ?? bruto).toFixed(2));
              const valorComissao = Number(Math.max(0, bruto - liq).toFixed(2));
              return {
                tipo: item.tipo || 'Comissão',
                vencimento: item.vencimento || '-',
                valorComissao
              };
            })
            .filter((item) => item.valorComissao > 0);
        }
      }

      const comissaoAlocada = Number(
        rawCommissionItems.reduce((acc, i) => acc + i.valorComissao, 0).toFixed(2)
      );
      const baseComissao = comissaoTotal > 0 ? comissaoTotal : comissaoAlocada;
      let saldoAmortizado = baseComissao;

      const rows: CommissionInstallmentRow[] = rawCommissionItems.map((item, idx) => {
        const installmentKey = `${idx}_${item.vencimento || 'semdata'}_${(item.tipo || '').trim().toLowerCase()}`;
        const paidEntry = paidMap[installmentKey];
        const pago = Boolean(paidEntry?.pago);
        const vencDate = parseDateBR(item.vencimento);
        const atrasada = !pago && vencDate !== null && vencDate < todayStart;
        const venceEmBreve = !pago && vencDate !== null && vencDate >= todayStart && vencDate <= next7Days;

        saldoAmortizado = Number(Math.max(0, saldoAmortizado - item.valorComissao).toFixed(2));

        return {
          key: `${rec.id}::${installmentKey}`,
          installmentKey,
          recordId: rec.id,
          record: rec,
          empreendimento: empName,
          unidade,
          torre,
          comprador,
          numeroParcela: idx + 1,
          totalParcelasComissao: rawCommissionItems.length,
          tipo: item.tipo,
          vencimento: item.vencimento,
          vencimentoDate: vencDate,
          mesAno: getMesAnoKey(vencDate),
          valorComissao: item.valorComissao,
          saldoRestante: saldoAmortizado,
          pago,
          dataPagamento: paidEntry?.dataPagamento,
          atrasada,
          venceEmBreve
        };
      });

      const parcelasPagas = rows.filter((r) => r.pago).length;
      const parcelasAtrasadas = rows.filter((r) => r.atrasada).length;
      const valorComissaoPaga = Number(
        rows.filter((r) => r.pago).reduce((acc, r) => acc + r.valorComissao, 0).toFixed(2)
      );
      const valorComissaoEmAberto = Number(
        Math.max(0, comissaoAlocada - valorComissaoPaga).toFixed(2)
      );
      const saldoNaoAlocado = Number(Math.max(0, baseComissao - comissaoAlocada).toFixed(2));
      const nextPending = rows
        .filter((r) => !r.pago && r.vencimentoDate)
        .sort((a, b) => a.vencimentoDate!.getTime() - b.vencimentoDate!.getTime())[0];

      summaries.push({
        record: rec,
        empreendimento: empName,
        unidade,
        torre,
        comprador: primaryCustomer?.nome || comprador,
        customers: clientCustomers,
        address: clientAddress,
        primaryCustomer,
        formattedAddress,
        percentualComissao: perc,
        valorTotalProposta: Number(rec.valorTotalProposta || 0),
        comissaoTotal: baseComissao,
        comissaoAlocada,
        saldoNaoAlocado,
        isViavel: saldoNaoAlocado <= 0.01,
        rows,
        totalParcelas: rows.length,
        parcelasPagas,
        parcelasAtrasadas,
        valorComissaoPaga,
        valorComissaoEmAberto,
        proximoVencimento: nextPending ? nextPending.vencimento : null
      });

      flattened.push(...rows);
    });

    flattened.sort((a, b) => {
      if (a.vencimentoDate && b.vencimentoDate) {
        return a.vencimentoDate.getTime() - b.vencimentoDate.getTime();
      }
      if (a.vencimentoDate) return -1;
      if (b.vencimentoDate) return 1;
      return a.empreendimento.localeCompare(b.empreendimento);
    });

    return { proposalSummaries: summaries, allRows: flattened };
  }, [records, savedExtractions, empreendimentos, installmentConfigs, todayStart, next7Days]);

  const availableEmpreendimentos = useMemo(() => {
    const set = new Set<string>();
    proposalSummaries.forEach((p) => {
      if (p.empreendimento) set.add(p.empreendimento);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [proposalSummaries]);

  const availableMonths = useMemo(() => {
    const map = new Map<string, number>();
    allRows.forEach((r) => {
      if (r.vencimentoDate) {
        const key = r.mesAno;
        const sortVal = r.vencimentoDate.getFullYear() * 100 + (r.vencimentoDate.getMonth() + 1);
        if (!map.has(key)) map.set(key, sortVal);
      }
    });
    return Array.from(map.entries())
      .sort((a, b) => a[1] - b[1])
      .map(([k]) => k);
  }, [allRows]);

  const availableTypes = useMemo(() => {
    const set = new Set<string>();
    allRows.forEach((r) => {
      if (r.tipo) set.add(r.tipo);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRows.filter((row) => {
      if (selectedEmpreendimento !== 'TODOS' && row.empreendimento !== selectedEmpreendimento) {
        return false;
      }
      if (typeFilter !== 'TODOS' && row.tipo !== typeFilter) {
        return false;
      }
      if (statusFilter === 'PAGAS' && !row.pago) return false;
      if (statusFilter === 'PENDENTES' && row.pago) return false;
      if (statusFilter === 'ATRASADAS' && !row.atrasada) return false;

      if (periodFilter === 'PROXIMOS_30') {
        if (!row.vencimentoDate || row.vencimentoDate < todayStart || row.vencimentoDate > next30Days) {
          return false;
        }
      } else if (periodFilter === 'ATRASADAS_PERIODO') {
        if (!row.atrasada) return false;
      } else if (periodFilter !== 'TODOS') {
        if (row.mesAno !== periodFilter) return false;
      }

      if (q) {
        const haystack = `${row.empreendimento} ${row.unidade} ${row.torre} ${row.comprador} ${row.tipo} ${row.vencimento}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, searchQuery, selectedEmpreendimento, typeFilter, statusFilter, periodFilter, todayStart, next30Days]);

  const filteredProposals = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return proposalSummaries.filter((prop) => {
      if (selectedEmpreendimento !== 'TODOS' && prop.empreendimento !== selectedEmpreendimento) {
        return false;
      }
      if (statusFilter === 'ATRASADAS' && prop.parcelasAtrasadas === 0) return false;
      if (statusFilter === 'PAGAS' && prop.parcelasPagas === 0) return false;
      if (statusFilter === 'PENDENTES' && prop.parcelasPagas >= prop.totalParcelas && prop.totalParcelas > 0) return false;

      if (periodFilter !== 'TODOS' || typeFilter !== 'TODOS') {
        const matchingRows = prop.rows.some((row) => {
          if (typeFilter !== 'TODOS' && row.tipo !== typeFilter) return false;
          if (periodFilter === 'PROXIMOS_30') {
            return Boolean(row.vencimentoDate && row.vencimentoDate >= todayStart && row.vencimentoDate <= next30Days);
          }
          if (periodFilter === 'ATRASADAS_PERIODO') return row.atrasada;
          if (periodFilter !== 'TODOS') return row.mesAno === periodFilter;
          return true;
        });
        if (!matchingRows) return false;
      }

      if (q) {
        const haystack = `${prop.empreendimento} ${prop.unidade} ${prop.torre} ${prop.comprador}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [proposalSummaries, searchQuery, selectedEmpreendimento, statusFilter, periodFilter, typeFilter, todayStart, next30Days]);

  // Strictly Commission KPIs
  const kpis = useMemo(() => {
    const totalComissao = Number(filteredRows.reduce((acc, r) => acc + r.valorComissao, 0).toFixed(2));
    const pagas = filteredRows.filter((r) => r.pago);
    const totalPago = Number(pagas.reduce((acc, r) => acc + r.valorComissao, 0).toFixed(2));
    const pendentes = filteredRows.filter((r) => !r.pago);
    const totalEmAberto = Number(pendentes.reduce((acc, r) => acc + r.valorComissao, 0).toFixed(2));
    const atrasadas = filteredRows.filter((r) => r.atrasada);
    const totalAtrasado = Number(atrasadas.reduce((acc, r) => acc + r.valorComissao, 0).toFixed(2));
    const pctQuitado = totalComissao > 0 ? Math.min(100, Number(((totalPago / totalComissao) * 100).toFixed(1))) : 0;

    return {
      totalComissao,
      totalPago,
      totalEmAberto,
      totalAtrasado,
      qtdTotal: filteredRows.length,
      qtdPagas: pagas.length,
      qtdPendentes: pendentes.length,
      qtdAtrasadas: atrasadas.length,
      pctQuitado
    };
  }, [filteredRows]);

  // Consolidated Commission Report per Unit (Unidade, Comissão Total, Comissão Paga, Comissões Devidas)
  const commissionReportData = useMemo(() => {
    const items = filteredProposals.map((prop) => {
      const comissaoTotal = Number((prop.comissaoTotal || prop.comissaoAlocada || 0).toFixed(2));
      const comissaoPaga = Number((prop.valorComissaoPaga || 0).toFixed(2));
      const comissoesDevidas = Number(Math.max(0, comissaoTotal - comissaoPaga).toFixed(2));
      const pctPago =
        comissaoTotal > 0
          ? Math.min(100, Number(((comissaoPaga / comissaoTotal) * 100).toFixed(1)))
          : 0;
      const status: 'QUITADA' | 'ATRASADA' | 'EM_ABERTO' =
        comissoesDevidas <= 0.01 && comissaoTotal > 0
          ? 'QUITADA'
          : prop.parcelasAtrasadas > 0
            ? 'ATRASADA'
            : 'EM_ABERTO';

      return {
        id: prop.record.id,
        empreendimento: prop.empreendimento,
        unidade: prop.unidade,
        torre: prop.torre,
        comprador: prop.comprador,
        cpf: prop.primaryCustomer?.cpf || '',
        telefone: prop.primaryCustomer?.telefone || '',
        email: prop.primaryCustomer?.email || '',
        rg: [prop.primaryCustomer?.rgNumero, prop.primaryCustomer?.rgOrgao].filter(Boolean).join(' '),
        endereco: prop.formattedAddress,
        comissaoTotal,
        comissaoPaga,
        comissoesDevidas,
        parcelasPagas: prop.parcelasPagas,
        totalParcelas: prop.totalParcelas,
        parcelasAtrasadas: prop.parcelasAtrasadas,
        proximoVencimento: prop.proximoVencimento,
        pctPago,
        status
      };
    });

    const totalComissao = Number(items.reduce((acc, i) => acc + i.comissaoTotal, 0).toFixed(2));
    const totalPago = Number(items.reduce((acc, i) => acc + i.comissaoPaga, 0).toFixed(2));
    const totalDevido = Number(Math.max(0, totalComissao - totalPago).toFixed(2));
    const pctGeralPago =
      totalComissao > 0
        ? Math.min(100, Number(((totalPago / totalComissao) * 100).toFixed(1)))
        : 0;
    const qtdQuitadas = items.filter((i) => i.status === 'QUITADA').length;
    const qtdAtrasadas = items.filter((i) => i.status === 'ATRASADA').length;

    return {
      items,
      totalComissao,
      totalPago,
      totalDevido,
      pctGeralPago,
      qtdQuitadas,
      qtdAtrasadas
    };
  }, [filteredProposals]);

  // Per-Proposal Overdue Installments Report
  const activeOverdueReport = useMemo(() => {
    if (!overdueReportRecordId) return null;
    const summary = proposalSummaries.find((p) => p.record.id === overdueReportRecordId);
    if (!summary) return null;

    const overdueRows = summary.rows
      .filter((r) => r.atrasada)
      .map((r) => {
        const diasAtraso = r.vencimentoDate
          ? Math.max(
              1,
              Math.floor((todayStart.getTime() - r.vencimentoDate.getTime()) / (1000 * 60 * 60 * 24))
            )
          : 0;
        return {
          ...r,
          diasAtraso
        };
      })
      .sort((a, b) => {
        if (a.vencimentoDate && b.vencimentoDate) {
          return a.vencimentoDate.getTime() - b.vencimentoDate.getTime();
        }
        return a.numeroParcela - b.numeroParcela;
      });

    const totalAtrasado = Number(
      overdueRows.reduce((acc, r) => acc + r.valorComissao, 0).toFixed(2)
    );
    const maiorAtrasoDias = overdueRows.reduce((max, r) => Math.max(max, r.diasAtraso), 0);
    const comissaoTotal = Number((summary.comissaoTotal || summary.comissaoAlocada || 0).toFixed(2));
    const comissaoPaga = Number((summary.valorComissaoPaga || 0).toFixed(2));
    const comissoesDevidas = Number(Math.max(0, comissaoTotal - comissaoPaga).toFixed(2));

    return {
      summary,
      overdueRows,
      totalAtrasado,
      maiorAtrasoDias,
      comissaoTotal,
      comissaoPaga,
      comissoesDevidas
    };
  }, [overdueReportRecordId, proposalSummaries, todayStart]);

  const handleTogglePaid = (row: CommissionInstallmentRow) => {
    const nextRecords = records.map((rec) => {
      if (rec.id !== row.recordId) return rec;
      const currentMap: Record<string, ParcelamentoPaymentStatus> = {
        ...(rec.parcelamentos_pagos || {})
      };
      if (row.pago) {
        delete currentMap[row.installmentKey];
      } else {
        currentMap[row.installmentKey] = {
          pago: true,
          dataPagamento: new Date().toISOString()
        };
      }
      return { ...rec, parcelamentos_pagos: currentMap };
    });
    persistRecords(nextRecords);
    showToast(
      row.pago
        ? `Parcela de comissão ${row.numeroParcela}/${row.totalParcelasComissao} retornada para Pendente.`
        : `Parcela de comissão ${row.numeroParcela}/${row.totalParcelasComissao} marcada como Paga!`,
      'success'
    );
  };

  const handleDeleteRecord = (recordId: string) => {
    const next = records.filter((r) => r.id !== recordId);
    persistRecords(next);
    if (expandedRecordId === recordId) setExpandedRecordId(null);
    if (overdueReportRecordId === recordId) setOverdueReportRecordId(null);
    showToast('Parcelamento de comissão removido.', 'info');
  };

  const handleClearAllData = () => {
    persistRecords([]);
    setExpandedRecordId(null);
    setOverdueReportRecordId(null);
    setSimEmpreendimento('');
    setSimUnidade('');
    setSimTorre('');
    setSimComprador('');
    setSimValorImovel(0);
    setSimPercentualComissao(5);
    setSimValorComissaoAlvo(0);
    setSimPayments([]);
    clearFilters();
    setConfirmClearAll(false);
    showToast('Todos os dados de parcelamentos de comissões foram apagados.', 'success');
  };

  const importSearchResults = useMemo(() => {
    const q = importSearchQuery
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    if (!q) return savedExtractions.slice(0, 12);

    return savedExtractions.filter((ext) => {
      const emp = ext.property?.empreendimento || '';
      const unid = ext.property?.unidade || '';
      const torre = ext.property?.torre || '';
      const buyers = (ext.customers || []).map((c) => `${c.nome || ''} ${c.cpf || ''}`).join(' ');
      const team = `${ext.sales_team?.corretor1 || ''} ${ext.sales_team?.corretor2 || ''} ${ext.sales_team?.gerente || ''}`;
      const val = String(ext.valorTotalProposta || '');
      const haystack = `${emp} ${unid} ${torre} ${buyers} ${team} ${val}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      return haystack.includes(q);
    });
  }, [savedExtractions, importSearchQuery]);

  const handleImportExtraction = (ext: SavedExtraction) => {
    const newRecord: ParcelamentoRecord = {
      id: `parc_${Date.now()}`,
      sourceExtractionId: ext.id,
      isDirectCommissionPlan: false,
      empreendimento: ext.property?.empreendimento || 'Sem Empreendimento',
      unidade: ext.property?.unidade || '-',
      torre: ext.property?.torre || '',
      comprador: ext.customers?.[0]?.nome || 'Comprador não informado',
      customers: Array.isArray(ext.customers) ? ext.customers.map((c) => ({ ...c })) : [],
      address: ext.address ? { ...ext.address } : undefined,
      valorTotalProposta: Number(ext.valorTotalProposta || 0),
      valorTotalComissao: ext.valorTotalComissao,
      percentualComissao: Number(ext.percentualComissao ?? 5) || 5,
      forma_pagamento_comissao: ext.forma_pagamento_comissao,
      manual_waterfall: ext.manual_waterfall,
      payments: Array.isArray(ext.payments) ? ext.payments : [],
      parcelamentos_pagos: ext.parcelamentos_pagos ? { ...ext.parcelamentos_pagos } : {},
      created_at: new Date().toISOString()
    };

    persistRecords([newRecord, ...records]);
    setExpandedRecordId(newRecord.id);
    setImportSearchQuery('');
    setIsImportDropdownOpen(false);
    setSubTab('propostas');
    showToast(
      `Parcelamento das comissões de ${newRecord.empreendimento} - Unid. ${newRecord.unidade} importado!`,
      'success'
    );
  };

  // Commission Simulator calculations
  const simExpandedRows = useMemo(() => {
    const items = expandDirectCommissionSeries(simPayments, installmentConfigs);
    const totalSeries = Number(items.reduce((acc, i) => acc + i.valorComissao, 0).toFixed(2));
    const alvo = simValorComissaoAlvo > 0 ? simValorComissaoAlvo : totalSeries;
    let saldo = alvo;
    return items.map((item, idx) => {
      saldo = Number(Math.max(0, saldo - item.valorComissao).toFixed(2));
      return {
        numero: idx + 1,
        ...item,
        saldoRestante: saldo
      };
    });
  }, [simPayments, installmentConfigs, simValorComissaoAlvo]);

  const simSomaParcelas = useMemo(() => {
    return Number(simPayments.reduce((acc, p) => acc + (Number(p.valorTotal) || 0), 0).toFixed(2));
  }, [simPayments]);

  const simDiferencaComissao = useMemo(() => {
    return Number((simValorComissaoAlvo - simSomaParcelas).toFixed(2));
  }, [simValorComissaoAlvo, simSomaParcelas]);

  const handleSaveSimulatorToParcelamentos = () => {
    if (simPayments.length === 0 || simSomaParcelas <= 0) {
      showToast('Adicione pelo menos uma série de parcelas de comissão com valor maior que zero.', 'error');
      return;
    }
    const totalComissao = simValorComissaoAlvo > 0 ? simValorComissaoAlvo : simSomaParcelas;
    const newRecord: ParcelamentoRecord = {
      id: `parc_${Date.now()}`,
      isDirectCommissionPlan: true,
      empreendimento: simEmpreendimento.trim() || 'Parcelamento de Comissão',
      unidade: simUnidade.trim() || '-',
      torre: simTorre.trim() || '',
      comprador: simComprador.trim() || 'Cliente',
      valorTotalProposta: simValorImovel || 0,
      valorTotalComissao: totalComissao,
      percentualComissao: simPercentualComissao || 5,
      forma_pagamento_comissao: 'PAGADORIA',
      payments: simPayments.map((p) => ({ ...p })),
      parcelamentos_pagos: {},
      created_at: new Date().toISOString()
    };
    persistRecords([newRecord, ...records]);
    setExpandedRecordId(newRecord.id);
    setSubTab('propostas');
    showToast('Parcelamento de comissão salvo com sucesso!', 'success');
  };

  const handleExportCSV = (rowsToExport: CommissionInstallmentRow[], filenamePrefix = 'parcelamentos_comissoes') => {
    if (rowsToExport.length === 0) {
      showToast('Não há parcelas de comissão para exportar.', 'info');
      return;
    }
    const headers = [
      'Empreendimento',
      'Unidade',
      'Torre',
      'Comprador',
      'Parcela_Comissao',
      'Origem_Tipo',
      'Vencimento',
      'Valor_Comissao',
      'Saldo_Restante_Comissao',
      'Status',
      'Data_Pagamento'
    ];
    const escapeCsv = (val: any) => {
      const str = String(val ?? '');
      if (str.includes(';') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };
    const lines = [
      headers.join(';'),
      ...rowsToExport.map((r) =>
        [
          escapeCsv(r.empreendimento),
          escapeCsv(r.unidade),
          escapeCsv(r.torre),
          escapeCsv(r.comprador),
          `${r.numeroParcela}/${r.totalParcelasComissao}`,
          escapeCsv(r.tipo),
          escapeCsv(r.vencimento),
          r.valorComissao.toFixed(2),
          r.saldoRestante.toFixed(2),
          r.pago ? 'PAGO' : r.atrasada ? 'ATRASADA' : 'PENDENTE',
          r.dataPagamento ? new Date(r.dataPagamento).toLocaleDateString('pt-BR') : ''
        ].join(';')
      )
    ];

    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${filenamePrefix}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(`Arquivo CSV exportado com ${rowsToExport.length} parcela(s) de comissão.`, 'success');
  };

  const handleExportCommissionReportCSV = () => {
    if (commissionReportData.items.length === 0) {
      showToast('Não há unidades no relatório de comissões para exportar.', 'info');
      return;
    }
    const headers = [
      'Unidade',
      'Torre',
      'Empreendimento',
      'Comprador',
      'CPF_Cliente',
      'RG_Cliente',
      'Telefone_Cliente',
      'Email_Cliente',
      'Endereco_Cliente',
      'Comissao_Total',
      'Comissao_Paga',
      'Comissoes_Devidas',
      'Parcelas_Pagas',
      'Total_Parcelas',
      'Percentual_Pago',
      'Status'
    ];
    const escapeCsv = (val: any) => {
      const str = String(val ?? '');
      if (str.includes(';') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };
    const lines = [
      headers.join(';'),
      ...commissionReportData.items.map((item) =>
        [
          escapeCsv(item.unidade),
          escapeCsv(item.torre),
          escapeCsv(item.empreendimento),
          escapeCsv(item.comprador),
          escapeCsv(item.cpf),
          escapeCsv(item.rg),
          escapeCsv(item.telefone),
          escapeCsv(item.email),
          escapeCsv(item.endereco),
          item.comissaoTotal.toFixed(2),
          item.comissaoPaga.toFixed(2),
          item.comissoesDevidas.toFixed(2),
          item.parcelasPagas,
          item.totalParcelas,
          item.pctPago.toFixed(1),
          item.status === 'QUITADA'
            ? 'QUITADA'
            : item.status === 'ATRASADA'
              ? 'COM ATRASO'
              : 'EM ABERTO'
        ].join(';')
      )
    ];

    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `relatorio_comissoes_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(
      `Relatório de Comissões exportado com ${commissionReportData.items.length} unidade(s).`,
      'success'
    );
  };

  const handleExportProposalOverdueCSV = () => {
    if (!activeOverdueReport || activeOverdueReport.overdueRows.length === 0) {
      showToast('Esta proposta não possui parcelas atrasadas para exportar.', 'info');
      return;
    }
    const { summary, overdueRows } = activeOverdueReport;
    const headers = [
      'Empreendimento',
      'Unidade',
      'Torre',
      'Comprador',
      'CPF_Cliente',
      'Telefone_Cliente',
      'Email_Cliente',
      'Endereco_Cliente',
      'Parcela',
      'Origem_Tipo',
      'Vencimento',
      'Dias_Atraso',
      'Valor_Comissao_Atrasada',
      'Saldo_Restante_Comissao'
    ];
    const escapeCsv = (val: any) => {
      const str = String(val ?? '');
      if (str.includes(';') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };
    const lines = [
      headers.join(';'),
      ...overdueRows.map((r) =>
        [
          escapeCsv(r.empreendimento),
          escapeCsv(r.unidade),
          escapeCsv(r.torre),
          escapeCsv(summary.comprador),
          escapeCsv(summary.primaryCustomer?.cpf || ''),
          escapeCsv(summary.primaryCustomer?.telefone || ''),
          escapeCsv(summary.primaryCustomer?.email || ''),
          escapeCsv(summary.formattedAddress || ''),
          `${r.numeroParcela}/${r.totalParcelasComissao}`,
          escapeCsv(r.tipo),
          escapeCsv(r.vencimento),
          r.diasAtraso,
          r.valorComissao.toFixed(2),
          r.saldoRestante.toFixed(2)
        ].join(';')
      )
    ];

    const safeEmp = summary.empreendimento.replace(/\s+/g, '_').toLowerCase();
    const safeUnid = summary.unidade.replace(/\s+/g, '_').toLowerCase();
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `parcelas_atrasadas_${safeEmp}_unid_${safeUnid}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(
      `Relatório de parcelas atrasadas exportado (${overdueRows.length} parcela(s)).`,
      'success'
    );
  };

  const buildCurrentPrintReport = (): PrintReportPayload | null => {
    const nowStr = `${new Date().toLocaleDateString('pt-BR')} às ${new Date().toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit'
    })}`;

    if (activeOverdueReport) {
      const {
        summary,
        overdueRows,
        totalAtrasado,
        maiorAtrasoDias,
        comissaoTotal,
        comissaoPaga,
        comissoesDevidas
      } = activeOverdueReport;
      const safeEmp = summary.empreendimento.replace(/\s+/g, '_').toLowerCase();
      const safeUnid = summary.unidade.replace(/\s+/g, '_').toLowerCase();

      return {
        title: 'Relatório de Parcelas Atrasadas',
        subtitle: 'Parcelas de comissão vencidas e pendentes de recebimento',
        filenameBase: `parcelas_atrasadas_${safeEmp}_unid_${safeUnid}`,
        generatedAt: nowStr,
        meta: [
          { label: 'Empreendimento', value: summary.empreendimento },
          {
            label: 'Unidade',
            value: `${summary.unidade}${summary.torre ? ` / ${summary.torre}` : ''}`
          },
          { label: 'Comprador', value: summary.comprador }
        ],
        clientSections: buildClientSections(summary.customers, summary.address, summary.comprador),
        kpis: [
          {
            label: 'Parcelas Atrasadas',
            value: `${overdueRows.length} / ${summary.totalParcelas}`,
            note: maiorAtrasoDias > 0 ? `Maior atraso: ${maiorAtrasoDias} dia(s)` : 'Sem atraso',
            tone: overdueRows.length > 0 ? 'red' : 'emerald'
          },
          {
            label: 'Total em Atraso',
            value: formatBRL(totalAtrasado),
            note: 'Comissões vencidas',
            tone: overdueRows.length > 0 ? 'red' : 'emerald'
          },
          {
            label: 'Comissão Paga',
            value: formatBRL(comissaoPaga),
            note: `de ${formatBRL(comissaoTotal)} total`,
            tone: 'emerald'
          },
          {
            label: 'Comissões Devidas',
            value: formatBRL(comissoesDevidas),
            note: 'Atrasadas + a vencer',
            tone: 'indigo'
          }
        ],
        columns: [
          { header: 'Parcela', align: 'center' },
          { header: 'Vencimento', align: 'center' },
          { header: 'Dias em Atraso', align: 'center' },
          { header: 'Origem / Tipo', align: 'left' },
          { header: 'Valor em Atraso', align: 'right' },
          { header: 'Saldo Restante', align: 'right' }
        ],
        rows: overdueRows.map((r) => [
          `${r.numeroParcela}/${r.totalParcelasComissao}`,
          r.vencimento,
          `${r.diasAtraso} ${r.diasAtraso === 1 ? 'dia' : 'dias'}`,
          r.tipo,
          formatBRL(r.valorComissao),
          formatBRL(r.saldoRestante)
        ]),
        footerRow:
          overdueRows.length > 0
            ? [
                '',
                '',
                '',
                `TOTAL EM ATRASO (${overdueRows.length} parcela${overdueRows.length === 1 ? '' : 's'})`,
                formatBRL(totalAtrasado),
                ''
              ]
            : undefined,
        emptyMessage: `Nenhuma parcela atrasada nesta proposta para a unidade ${summary.unidade}.`
      };
    }

    if (subTab === 'relatorio') {
      if (commissionReportData.items.length === 0) return null;
      return {
        title: 'Relatório de Comissões por Unidade',
        subtitle: 'Consolidado de Comissão Total, Comissão Paga e Comissões Devidas',
        filenameBase: 'relatorio_comissoes_unidades',
        generatedAt: nowStr,
        meta: [
          {
            label: 'Filtro Empreendimento',
            value: selectedEmpreendimento === 'TODOS' ? 'Todos' : selectedEmpreendimento
          },
          { label: 'Unidades', value: String(commissionReportData.items.length) }
        ],
        kpis: [
          {
            label: 'Comissão Total',
            value: formatBRL(commissionReportData.totalComissao),
            note: `${commissionReportData.items.length} unidade(s)`,
            tone: 'amber'
          },
          {
            label: 'Comissão Paga',
            value: formatBRL(commissionReportData.totalPago),
            note: `${commissionReportData.pctGeralPago}% quitado`,
            tone: 'emerald'
          },
          {
            label: 'Comissões Devidas',
            value: formatBRL(commissionReportData.totalDevido),
            note:
              commissionReportData.qtdAtrasadas > 0
                ? `${commissionReportData.qtdAtrasadas} unidade(s) com atraso`
                : 'Saldo a receber',
            tone: commissionReportData.qtdAtrasadas > 0 ? 'red' : 'indigo'
          }
        ],
        columns: [
          { header: 'Unidade', align: 'left' },
          { header: 'Empreendimento', align: 'left' },
          { header: 'Cliente / Cadastro', align: 'left' },
          { header: 'Comissão Total', align: 'right' },
          { header: 'Comissão Paga', align: 'right' },
          { header: 'Comissões Devidas', align: 'right' },
          { header: 'Situação', align: 'center' }
        ],
        rows: commissionReportData.items.map((item) => {
          const clientDetails = [
            item.comprador,
            item.cpf ? `CPF: ${item.cpf}` : '',
            item.telefone ? `Tel: ${item.telefone}` : '',
            item.email ? item.email : ''
          ]
            .filter(Boolean)
            .join(' | ');
          return [
            `Unid. ${item.unidade}${item.torre ? ` / ${item.torre}` : ''}`,
            item.empreendimento,
            clientDetails,
            formatBRL(item.comissaoTotal),
            `${formatBRL(item.comissaoPaga)} (${item.parcelasPagas}/${item.totalParcelas})`,
            formatBRL(item.comissoesDevidas),
            item.status === 'QUITADA'
              ? 'Quitada'
              : item.status === 'ATRASADA'
                ? `Com Atraso (${item.parcelasAtrasadas})`
                : 'Em Aberto'
          ];
        }),
        footerRow: [
          'TOTAL GERAL',
          `${commissionReportData.items.length} unidade(s)`,
          '',
          formatBRL(commissionReportData.totalComissao),
          formatBRL(commissionReportData.totalPago),
          formatBRL(commissionReportData.totalDevido),
          `${commissionReportData.pctGeralPago}% pago`
        ]
      };
    }

    if (subTab === 'simulador') {
      if (simExpandedRows.length === 0) return null;
      return {
        title: 'Simulação de Parcelamento de Comissões',
        subtitle: 'Cronograma simulado exclusivo de parcelas de corretagem',
        filenameBase: 'simulacao_parcelamento_comissoes',
        generatedAt: nowStr,
        meta: [
          { label: 'Empreendimento', value: simEmpreendimento || 'Não informado' },
          { label: 'Unidade', value: simUnidade || '-' },
          { label: 'Comprador', value: simComprador || 'Não informado' }
        ],
        kpis: [
          {
            label: 'Comissão Alvo',
            value: formatBRL(simValorComissaoAlvo || simSomaParcelas),
            tone: 'amber'
          },
          {
            label: 'Total Parcelado',
            value: formatBRL(simSomaParcelas),
            note: `${simExpandedRows.length} parcela(s)`,
            tone: 'emerald'
          },
          {
            label: 'Diferença',
            value: formatBRL(simValorComissaoAlvo > 0 ? simDiferencaComissao : 0),
            tone: Math.abs(simDiferencaComissao) < 0.01 ? 'emerald' : 'red'
          }
        ],
        columns: [
          { header: 'Parcela', align: 'center' },
          { header: 'Vencimento', align: 'center' },
          { header: 'Origem / Descrição', align: 'left' },
          { header: 'Valor da Comissão', align: 'right' },
          { header: 'Saldo Restante', align: 'right' }
        ],
        rows: simExpandedRows.map((row) => [
          `${row.numero}/${simExpandedRows.length}`,
          row.vencimento,
          row.tipo,
          formatBRL(row.valorComissao),
          formatBRL(row.saldoRestante)
        ]),
        footerRow: ['', '', `TOTAL (${simExpandedRows.length} parcelas)`, formatBRL(simSomaParcelas), 'R$ 0,00']
      };
    }

    if (filteredRows.length === 0) return null;
    return {
      title: 'Parcelamentos de Comissões',
      subtitle: 'Cronograma exclusivo de recebimento e amortização de comissões',
      filenameBase: 'parcelamentos_comissoes',
      generatedAt: nowStr,
      meta: [
        {
          label: 'Empreendimento',
          value: selectedEmpreendimento === 'TODOS' ? 'Todos' : selectedEmpreendimento
        },
        { label: 'Status', value: statusFilter },
        { label: 'Parcelas', value: String(filteredRows.length) }
      ],
      kpis: [
        {
          label: 'Total Comissões',
          value: formatBRL(kpis.totalComissao),
          note: `${kpis.qtdTotal} parcela(s)`,
          tone: 'amber'
        },
        {
          label: 'Comissões Pagas',
          value: formatBRL(kpis.totalPago),
          note: `${kpis.pctQuitado}%`,
          tone: 'emerald'
        },
        {
          label: 'A Receber',
          value: formatBRL(kpis.totalEmAberto),
          note: `${kpis.qtdPendentes} pendente(s)`,
          tone: 'indigo'
        },
        {
          label: 'Em Atraso',
          value: formatBRL(kpis.totalAtrasado),
          note: `${kpis.qtdAtrasadas} vencida(s)`,
          tone: kpis.qtdAtrasadas > 0 ? 'red' : 'emerald'
        }
      ],
      columns: [
        { header: 'Vencimento', align: 'center' },
        { header: 'Empreendimento / Unid.', align: 'left' },
        { header: 'Comprador', align: 'left' },
        { header: 'Parcela / Origem', align: 'left' },
        { header: 'Valor Comissão', align: 'right' },
        { header: 'Saldo Restante', align: 'right' },
        { header: 'Status', align: 'center' }
      ],
      rows: filteredRows.map((row) => [
        row.vencimento,
        `${row.empreendimento} (Unid. ${row.unidade}${row.torre ? ` / ${row.torre}` : ''})`,
        row.comprador,
        `${row.tipo} (${row.numeroParcela}/${row.totalParcelasComissao})`,
        formatBRL(row.valorComissao),
        formatBRL(row.saldoRestante),
        row.pago ? 'Pago' : row.atrasada ? 'Atrasada' : 'Pendente'
      ]),
      footerRow: [
        'TOTAL',
        `${filteredProposals.length} contrato(s)`,
        '',
        `${filteredRows.length} parcela(s)`,
        formatBRL(kpis.totalComissao),
        '',
        `${kpis.pctQuitado}% pago`
      ]
    };
  };

  const triggerHiddenIframePrint = (payload: PrintReportPayload) => {
    try {
      const existing = document.getElementById('rj-parcelamentos-print-frame');
      if (existing) existing.remove();

      const iframe = document.createElement('iframe');
      iframe.id = 'rj-parcelamentos-print-frame';
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.visibility = 'hidden';
      document.body.appendChild(iframe);

      const isLandscape = payload.columns.length >= 7;
      const metaHtml = payload.meta
        .map(
          (m) =>
            `<span><strong>${escapeHtml(m.label)}:</strong> ${escapeHtml(m.value)}</span>`
        )
        .join(' &nbsp;|&nbsp; ');

      const kpiHtml = payload.kpis
        .map(
          (k) => `
            <div class="kpi-box">
              <div class="kpi-label">${escapeHtml(k.label)}</div>
              <div class="kpi-value">${escapeHtml(k.value)}</div>
              ${k.note ? `<div class="kpi-note">${escapeHtml(k.note)}</div>` : ''}
            </div>`
        )
        .join('');

      const theadHtml = payload.columns
        .map(
          (col) =>
            `<th style="text-align:${col.align || 'left'}">${escapeHtml(col.header)}</th>`
        )
        .join('');

      const tbodyHtml =
        payload.rows.length === 0
          ? `<tr><td colspan="${payload.columns.length}" style="text-align:center;padding:18px;color:#475569;">${escapeHtml(payload.emptyMessage || 'Nenhum registro encontrado.')}</td></tr>`
          : payload.rows
              .map(
                (row) =>
                  `<tr>${row
                    .map(
                      (cell, idx) =>
                        `<td style="text-align:${payload.columns[idx]?.align || 'left'}">${escapeHtml(cell)}</td>`
                    )
                    .join('')}</tr>`
              )
              .join('');

      const tfootHtml = payload.footerRow
        ? `<tfoot><tr>${payload.footerRow
            .map(
              (cell, idx) =>
                `<td style="text-align:${payload.columns[idx]?.align || 'left'}">${escapeHtml(cell)}</td>`
            )
            .join('')}</tr></tfoot>`
        : '';

      const clientSectionsHtml = (payload.clientSections || [])
        .map(
          (sec) => `
            <div class="client-card">
              <div class="client-title">${escapeHtml(sec.heading)}</div>
              <div class="client-grid">
                ${sec.fields
                  .map(
                    (f) => `
                      <div class="client-field${f.label === 'Endereço' ? ' client-field-wide' : ''}">
                        <span class="client-label">${escapeHtml(f.label)}</span>
                        <span class="client-val">${escapeHtml(f.value)}</span>
                      </div>`
                  )
                  .join('')}
              </div>
            </div>`
        )
        .join('');

      const htmlDoc = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(payload.title)}</title>
  <style>
    @page { size: A4 ${isLandscape ? 'landscape' : 'portrait'}; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 0;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header {
      border-bottom: 2px solid #0f172a;
      padding-bottom: 10px;
      margin-bottom: 14px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 12px;
    }
    .title { font-size: 16px; font-weight: 800; margin: 0 0 3px 0; text-transform: uppercase; letter-spacing: 0.03em; }
    .subtitle { font-size: 10px; color: #475569; margin: 0; }
    .meta { font-size: 10px; color: #334155; margin-bottom: 10px; padding: 6px 10px; background: #f8fafc; border: 1px solid #cbd5e1; }
    .client-card { border: 1px solid #64748b; margin-bottom: 12px; background: #ffffff; page-break-inside: avoid; break-inside: avoid; }
    .client-title { background: #e2e8f0; color: #0f172a; font-size: 8.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; padding: 5px 8px; border-bottom: 1px solid #64748b; }
    .client-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px 10px; padding: 8px; }
    .client-field { display: flex; flex-direction: column; }
    .client-field-wide { grid-column: span 3; }
    .client-label { font-size: 7.5px; font-weight: 700; text-transform: uppercase; color: #64748b; }
    .client-val { font-size: 9.5px; font-weight: 600; color: #0f172a; margin-top: 1px; }
    .kpis { display: grid; grid-template-columns: repeat(${Math.max(1, payload.kpis.length)}, 1fr); gap: 8px; margin-bottom: 14px; }
    .kpi-box { border: 1px solid #94a3b8; padding: 8px 10px; background: #ffffff; }
    .kpi-label { font-size: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; }
    .kpi-value { font-family: "JetBrains Mono", Consolas, monospace; font-size: 13px; font-weight: 800; color: #0f172a; margin-top: 3px; }
    .kpi-note { font-size: 8.5px; color: #64748b; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; border: 1px solid #0f172a; font-family: "JetBrains Mono", Consolas, monospace; font-size: 9px; }
    th, td { border: 1px solid #334155; padding: 5px 6px; vertical-align: middle; }
    thead th { background: #e2e8f0; color: #0f172a; font-weight: 800; text-transform: uppercase; font-size: 8px; }
    tfoot td { background: #f1f5f9; font-weight: 800; border-top: 2px solid #0f172a; }
    tr { page-break-inside: avoid; break-inside: avoid; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1 class="title">${escapeHtml(payload.title)}</h1>
      <p class="subtitle">${escapeHtml(payload.subtitle)}</p>
    </div>
    <div style="font-size:9px;color:#475569;text-align:right;">
      Emitido em ${escapeHtml(payload.generatedAt)}
    </div>
  </div>
  ${payload.meta.length > 0 ? `<div class="meta">${metaHtml}</div>` : ''}
  ${clientSectionsHtml}
  ${payload.kpis.length > 0 ? `<div class="kpis">${kpiHtml}</div>` : ''}
  <table>
    <thead><tr>${theadHtml}</tr></thead>
    <tbody>${tbodyHtml}</tbody>
    ${tfootHtml}
  </table>
</body>
</html>`;

      const doc = iframe.contentWindow?.document || iframe.contentDocument;
      if (!doc) return;
      doc.open();
      doc.write(htmlDoc);
      doc.close();

      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          // Fallback already available via Preview Modal & Download PDF
        }
        setTimeout(() => {
          iframe.remove();
        }, 4000);
      }, 250);
    } catch {
      // Preview modal & PDF download remain active
    }
  };

  const downloadReportPDF = (payload: PrintReportPayload) => {
    try {
      const isLandscape = payload.columns.length >= 7;
      const doc = new jsPDF({
        orientation: isLandscape ? 'landscape' : 'portrait',
        unit: 'mm',
        format: 'a4'
      });
      const pageWidth = doc.internal.pageSize.getWidth();
      const margin = 12;

      // Header
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.setTextColor(15, 23, 42);
      doc.text(payload.title.toUpperCase(), margin, 16);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      doc.text(payload.subtitle, margin, 21);
      doc.text(`Emitido em ${payload.generatedAt}`, pageWidth - margin, 16, { align: 'right' });

      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.5);
      doc.line(margin, 24, pageWidth - margin, 24);

      let cursorY = 29;

      // Metadata line
      if (payload.meta.length > 0) {
        const metaText = payload.meta.map((m) => `${m.label}: ${m.value}`).join('   |   ');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(30, 41, 59);
        const splitMeta = doc.splitTextToSize(metaText, pageWidth - margin * 2);
        doc.text(splitMeta, margin, cursorY);
        cursorY += splitMeta.length * 4.5 + 3;
      }

      // Client Registration Sections
      if (payload.clientSections && payload.clientSections.length > 0) {
        payload.clientSections.forEach((sec) => {
          const pairs: Array<Array<string | { content: string; colSpan?: number }>> = [];
          const regularFields = sec.fields.filter((f) => f.label !== 'Endereço');
          const addrField = sec.fields.find((f) => f.label === 'Endereço');
          for (let i = 0; i < regularFields.length; i += 2) {
            const left = regularFields[i];
            const right = regularFields[i + 1];
            pairs.push([
              `${left.label}: ${left.value}`,
              right ? `${right.label}: ${right.value}` : ''
            ]);
          }
          if (addrField) {
            pairs.push([{ content: `Endereço: ${addrField.value}`, colSpan: 2 }]);
          }

          autoTable(doc, {
            startY: cursorY,
            margin: { left: margin, right: margin },
            head: [[{ content: sec.heading.toUpperCase(), colSpan: 2 }]],
            body: pairs,
            theme: 'grid',
            styles: {
              font: 'helvetica',
              fontSize: 7.5,
              cellPadding: 1.8,
              lineColor: [148, 163, 184],
              lineWidth: 0.2,
              textColor: [15, 23, 42]
            },
            headStyles: {
              fillColor: [226, 232, 240],
              textColor: [15, 23, 42],
              fontStyle: 'bold',
              fontSize: 7.5
            }
          });
          cursorY = ((doc as any).lastAutoTable?.finalY || cursorY) + 4;
        });
      }

      // KPI Strip
      if (payload.kpis.length > 0) {
        const gap = 3;
        const boxWidth =
          (pageWidth - margin * 2 - gap * (payload.kpis.length - 1)) / payload.kpis.length;
        const boxHeight = 16;

        payload.kpis.forEach((kpi, idx) => {
          const x = margin + idx * (boxWidth + gap);
          doc.setDrawColor(148, 163, 184);
          doc.setFillColor(248, 250, 252);
          doc.setLineWidth(0.25);
          doc.rect(x, cursorY, boxWidth, boxHeight, 'FD');

          doc.setFont('helvetica', 'bold');
          doc.setFontSize(6.5);
          doc.setTextColor(100, 116, 139);
          doc.text(kpi.label.toUpperCase(), x + 2.5, cursorY + 4.5);

          doc.setFont('courier', 'bold');
          doc.setFontSize(10);
          if (kpi.tone === 'red') {
            doc.setTextColor(185, 28, 28);
          } else if (kpi.tone === 'emerald') {
            doc.setTextColor(4, 120, 87);
          } else if (kpi.tone === 'amber') {
            doc.setTextColor(146, 64, 14);
          } else {
            doc.setTextColor(15, 23, 42);
          }
          doc.text(kpi.value, x + 2.5, cursorY + 10.5);

          if (kpi.note) {
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(6.5);
            doc.setTextColor(100, 116, 139);
            doc.text(kpi.note, x + 2.5, cursorY + 14.3);
          }
        });
        cursorY += boxHeight + 5;
      }

      // Data Table
      const columnStyles: Record<number, { halign: 'left' | 'right' | 'center' }> = {};
      payload.columns.forEach((c, idx) => {
        columnStyles[idx] = { halign: c.align || 'left' };
      });

      const bodyRows =
        payload.rows.length > 0
          ? payload.rows
          : [[payload.emptyMessage || 'Nenhum registro encontrado.']];

      autoTable(doc, {
        startY: cursorY,
        margin: { left: margin, right: margin },
        head: [payload.columns.map((c) => c.header)],
        body: bodyRows,
        foot: payload.footerRow ? [payload.footerRow] : undefined,
        theme: 'grid',
        styles: {
          font: 'courier',
          fontSize: 7.5,
          cellPadding: 2,
          lineColor: [51, 65, 85],
          lineWidth: 0.2,
          textColor: [15, 23, 42]
        },
        headStyles: {
          fillColor: [226, 232, 240],
          textColor: [15, 23, 42],
          fontStyle: 'bold',
          fontSize: 7.5
        },
        footStyles: {
          fillColor: [241, 245, 249],
          textColor: [15, 23, 42],
          fontStyle: 'bold',
          fontSize: 7.5
        },
        columnStyles
      });

      const pageCount = doc.getNumberOfPages();
      for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(100, 116, 139);
        doc.text(
          `Página ${i} de ${pageCount}`,
          pageWidth - margin,
          doc.internal.pageSize.getHeight() - 7,
          { align: 'right' }
        );
      }

      doc.save(`${payload.filenameBase}_${new Date().toISOString().slice(0, 10)}.pdf`);
      showToast('PDF (A4) gerado e baixado com sucesso!', 'success');
    } catch {
      showToast('Erro ao gerar o PDF do relatório.', 'error');
    }
  };

  const handlePrintCurrentView = () => {
    const payload = buildCurrentPrintReport();
    if (!payload) {
      showToast('Não há dados nesta visualização para imprimir.', 'info');
      return;
    }
    setPrintPreview(payload);
    triggerHiddenIframePrint(payload);
  };

  const handleExportICS = (rowsToExport: CommissionInstallmentRow[]) => {
    const validRows = rowsToExport.filter((r) => r.vencimentoDate && !r.pago);
    if (validRows.length === 0) {
      showToast('Nenhuma parcela de comissão pendente com data válida para exportar.', 'info');
      return;
    }

    const formatICSDate = (date: Date) => {
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, '0');
      const d = String(date.getDate()).padStart(2, '0');
      return `${y}${m}${d}`;
    };

    const events = validRows.map((r) => {
      const dt = formatICSDate(r.vencimentoDate!);
      const summary = `Comissao ${r.numeroParcela}/${r.totalParcelasComissao} (${r.tipo}) - ${r.empreendimento} Unid ${r.unidade}`;
      const desc = `Comprador: ${r.comprador}\\nValor da Comissao: ${formatBRL(r.valorComissao)}\\nSaldo Restante: ${formatBRL(r.saldoRestante)}`;
      return [
        'BEGIN:VEVENT',
        `UID:${r.key.replace(/[^a-zA-Z0-9]/g, '')}@rjparcelamentos`,
        `DTSTART;VALUE=DATE:${dt}`,
        `DTEND;VALUE=DATE:${dt}`,
        `SUMMARY:${summary}`,
        `DESCRIPTION:${desc}`,
        'END:VEVENT'
      ].join('\r\n');
    });

    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//RJ Extrator//Parcelamentos Comissoes//PT-BR',
      ...events,
      'END:VCALENDAR'
    ].join('\r\n');

    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `agenda_comissoes_${new Date().toISOString().slice(0, 10)}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast(`Calendário .ics gerado com ${validRows.length} recebimento(s) de comissão.`, 'success');
  };

  const updateSimRow = (index: number, field: keyof PaymentInstallment, rawVal: any) => {
    setSimPayments((prev) => {
      const next = [...prev];
      const item = { ...next[index] };

      if (field === 'quantidade') {
        item.quantidade = Math.max(1, parseInt(rawVal, 10) || 1);
        item.valorTotal = Number((item.quantidade * (Number(item.valorUnitario) || 0)).toFixed(2));
      } else if (field === 'valorUnitario') {
        item.valorUnitario = Math.max(0, parseFloat(rawVal) || 0);
        item.valorTotal = Number(((Number(item.quantidade) || 1) * item.valorUnitario).toFixed(2));
      } else {
        (item as any)[field] = rawVal;
      }

      next[index] = item;
      return next;
    });
  };

  const addSimRow = () => {
    setSimPayments((prev) => [
      ...prev,
      {
        quantidade: 1,
        tipo: prev.length === 0 ? 'Ato' : 'Mensal',
        valorUnitario: 0,
        vencimento: getTodayBR(),
        valorTotal: 0,
        tipoDeducao: ''
      }
    ]);
  };

  const removeSimRow = (index: number) => {
    setSimPayments((prev) => prev.filter((_, i) => i !== index));
  };

  const clearSimulator = () => {
    setSimEmpreendimento('');
    setSimUnidade('');
    setSimTorre('');
    setSimComprador('');
    setSimValorImovel(0);
    setSimPercentualComissao(5);
    setSimValorComissaoAlvo(0);
    setSimPayments([]);
    showToast('Simulador limpo.', 'info');
  };

  const clearFilters = () => {
    setSearchQuery('');
    setSelectedEmpreendimento('TODOS');
    setStatusFilter('TODOS');
    setPeriodFilter('TODOS');
    setTypeFilter('TODOS');
  };

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    selectedEmpreendimento !== 'TODOS' ||
    statusFilter !== 'TODOS' ||
    periodFilter !== 'TODOS' ||
    typeFilter !== 'TODOS';

  const openLinkedOrCreate = (rec: ParcelamentoRecord, destination: 'extract' | 'rateio') => {
    if (rec.sourceExtractionId) {
      const matched = savedExtractions.find((e) => e.id === rec.sourceExtractionId);
      if (matched) {
        if (destination === 'rateio') {
          onOpenRateio(matched);
        } else {
          onOpenExtraction(matched);
        }
        return;
      }
    }
    onCreateProposalFromSimulator({
      empreendimento: rec.empreendimento,
      unidade: rec.unidade,
      torre: rec.torre,
      comprador: rec.comprador,
      valorTotalProposta: rec.valorTotalProposta || rec.valorTotalComissao || 0,
      percentualComissao: rec.percentualComissao,
      payments: rec.payments
    });
  };

  return (
    <motion.div
      key="parcelamentos"
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -16 }}
      className="space-y-6 w-full"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-md shadow-indigo-200">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-2xl font-bold text-slate-900 tracking-tight">Parcelamentos de Comissões</h2>
                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-200">
                  Restrito às Comissões
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-500">
                Acompanhamento exclusivo das parcelas de corretagem, vencimentos de recebimento, baixas e amortização até a quitação da comissão.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <button
            type="button"
            onClick={() => {
              setOverdueReportRecordId(null);
              setSubTab(subTab === 'relatorio' && !activeOverdueReport ? 'propostas' : 'relatorio');
            }}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer border ${
              subTab === 'relatorio' && !activeOverdueReport
                ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                : 'bg-amber-50 hover:bg-amber-100 border-amber-200 text-amber-800'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Relatório de Comissões
          </button>
          <button
            type="button"
            onClick={() => handleExportCSV(filteredRows, 'parcelamentos_comissoes')}
            disabled={filteredRows.length === 0}
            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Exportar CSV
          </button>
          <button
            type="button"
            onClick={() => handleExportICS(filteredRows)}
            disabled={filteredRows.length === 0}
            className="flex items-center gap-1.5 px-3 py-2 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
          >
            <CalendarPlus className="w-3.5 h-3.5" />
            Agenda (.ics)
          </button>
          <button
            type="button"
            onClick={handlePrintCurrentView}
            className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            Imprimir
          </button>
          {(records.length > 0 || simPayments.length > 0) && (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="flex items-center gap-1.5 px-3 py-2 bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Apagar Dados
            </button>
          )}
        </div>
      </div>

      {/* Inline Clear Confirmation Banner */}
      {confirmClearAll && (
        <div className="p-4 rounded-2xl bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print">
          <div className="flex items-center gap-2.5 text-red-800 text-xs font-semibold">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>Deseja apagar todos os parcelamentos de comissões desta janela? (Suas propostas no Dashboard permanecem intactas.)</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmClearAll(false)}
              className="px-3 py-1.5 bg-white border border-slate-200 text-slate-600 rounded-lg text-xs font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleClearAllData}
              className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold cursor-pointer"
            >
              Confirmar Exclusão
            </button>
          </div>
        </div>
      )}

      {/* Direct Proposal Import Search Field */}
      <div ref={importContainerRef} className="relative no-print">
        <div className="glass-panel rounded-2xl p-3.5 border border-indigo-200/80 bg-indigo-50/30">
          <label className="block text-[10px] font-bold uppercase tracking-wider text-indigo-700 mb-1.5 flex items-center gap-1.5">
            <Upload className="w-3.5 h-3.5" />
            Importar Comissões de Proposta (Pesquisa Rápida)
          </label>
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-indigo-500 absolute left-3.5 pointer-events-none" />
            <input
              ref={importSearchRef}
              type="text"
              value={importSearchQuery}
              onFocus={() => setIsImportDropdownOpen(true)}
              onChange={(e) => {
                setImportSearchQuery(e.target.value);
                setIsImportDropdownOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setIsImportDropdownOpen(false);
                }
              }}
              placeholder="Pesquise por cliente, CPF, empreendimento, unidade, torre ou corretor para importar somente as parcelas de comissão..."
              className="w-full pl-10 pr-24 py-2.5 text-xs bg-white border border-indigo-200 rounded-xl focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 outline-none text-slate-800 placeholder:text-slate-400"
            />
            <div className="absolute right-2.5 flex items-center gap-1.5">
              {importSearchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setImportSearchQuery('');
                    importSearchRef.current?.focus();
                  }}
                  title="Limpar pesquisa"
                  className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              <span className="text-[10px] font-mono font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-100">
                {savedExtractions.length} disp.
              </span>
            </div>
          </div>
        </div>

        {/* Live Search Results Dropdown */}
        {isImportDropdownOpen && (
          <div className="absolute left-0 right-0 mt-1.5 bg-white rounded-2xl border border-slate-200 shadow-xl z-30 overflow-hidden">
            <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <span>
                {importSearchQuery.trim()
                  ? `${importSearchResults.length} proposta(s) encontrada(s)`
                  : `Propostas recentes (${Math.min(12, savedExtractions.length)} de ${savedExtractions.length})`}
              </span>
              <button
                type="button"
                onClick={() => setIsImportDropdownOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer flex items-center gap-1"
              >
                <X className="w-3 h-3" />
                Fechar
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
              {importSearchResults.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400 italic">
                  {savedExtractions.length === 0
                    ? 'Nenhuma proposta salva encontrada no Dashboard.'
                    : `Nenhuma proposta encontrada para "${importSearchQuery}".`}
                </div>
              ) : (
                importSearchResults.map((ext) => {
                  const alreadyImported = records.some((r) => r.sourceExtractionId === ext.id);
                  const buyerName = ext.customers?.[0]?.nome || 'Comprador não informado';
                  const buyerCpf = ext.customers?.[0]?.cpf || '';
                  const perc = Number(ext.percentualComissao ?? 5) || 5;
                  const estComissao = Number(
                    ext.valorTotalComissao ?? (((ext.valorTotalProposta || 0) * perc) / 100)
                  );

                  return (
                    <div
                      key={ext.id}
                      onClick={() => handleImportExtraction(ext)}
                      className="px-4 py-3 hover:bg-indigo-50/50 transition-colors cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold text-slate-900">
                            {ext.property?.empreendimento || 'Sem Empreendimento'}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-mono font-bold">
                            Unid. {ext.property?.unidade || '-'}{ext.property?.torre ? ` / ${ext.property.torre}` : ''}
                          </span>
                          {alreadyImported && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9px] font-bold uppercase">
                              Já importada
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                          Cliente: <strong className="text-slate-700">{buyerName}</strong>
                          {buyerCpf ? ` • CPF: ${buyerCpf}` : ''}
                          {ext.sales_team?.corretor1 ? ` • Corretor: ${ext.sales_team.corretor1}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <p className="text-xs font-mono font-bold text-amber-700">
                            Comissão: {formatBRL(estComissao)}
                          </p>
                          <p className="text-[10px] text-slate-400 font-mono">
                            Taxa {perc}% • VGV {formatBRL(ext.valorTotalProposta || 0)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleImportExtraction(ext);
                          }}
                          className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-bold transition-all shadow-xs flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Importar
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 no-print">
        <div className="flex items-center gap-1.5 p-1 bg-slate-100 rounded-xl w-fit">
          <button
            type="button"
            onClick={() => {
              setOverdueReportRecordId(null);
              setSubTab('propostas');
            }}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              subTab === 'propostas' && !activeOverdueReport
                ? 'bg-white text-indigo-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            Comissões por Proposta ({filteredProposals.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setOverdueReportRecordId(null);
              setSubTab('agenda');
            }}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              subTab === 'agenda' && !activeOverdueReport
                ? 'bg-white text-indigo-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Calendar className="w-3.5 h-3.5" />
            Agenda de Comissões ({filteredRows.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setOverdueReportRecordId(null);
              setSubTab('relatorio');
            }}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              subTab === 'relatorio' && !activeOverdueReport
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Relatório de Comissões ({commissionReportData.items.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setOverdueReportRecordId(null);
              setSubTab('simulador');
            }}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              subTab === 'simulador' && !activeOverdueReport
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            Simulador de Comissão
          </button>
        </div>
      </div>

      {/* FOCUSED VIEW: RELATÓRIO DE PARCELAS ATRASADAS POR PROPOSTA */}
      {activeOverdueReport && (
        <div className="space-y-5">
          {/* Top Navigation & Report Header */}
          <div className="glass-panel rounded-2xl border border-red-200/80 bg-white overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200 bg-red-50/40 flex flex-col lg:flex-row lg:items-center justify-between gap-4 header-print">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setOverdueReportRecordId(null)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-colors cursor-pointer no-print"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Voltar
                  </button>
                  <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-red-600 no-print" />
                    Relatório de Parcelas Atrasadas
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                  <span>
                    <strong className="text-slate-900">{activeOverdueReport.summary.empreendimento}</strong>
                  </span>
                  <span className="font-mono font-bold text-slate-800">
                    Unid. {activeOverdueReport.summary.unidade}
                    {activeOverdueReport.summary.torre ? ` / ${activeOverdueReport.summary.torre}` : ''}
                  </span>
                  <span>
                    Comprador: <strong className="text-slate-800">{activeOverdueReport.summary.comprador}</strong>
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Emitido em {new Date().toLocaleDateString('pt-BR')} às{' '}
                    {new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 no-print shrink-0">
                <button
                  type="button"
                  onClick={handleExportProposalOverdueCSV}
                  disabled={activeOverdueReport.overdueRows.length === 0}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Exportar CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrintCurrentView}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-bold transition-all cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Imprimir Relatório
                </button>
              </div>
            </div>

            {/* Client Registration Details Panel */}
            <div className="p-4 sm:p-5 bg-slate-50/70 border-b border-slate-200 space-y-3 avoid-break">
              {buildClientSections(
                activeOverdueReport.summary.customers,
                activeOverdueReport.summary.address,
                activeOverdueReport.summary.comprador
              ).map((sec, sIdx) => (
                <div
                  key={sIdx}
                  className="rounded-xl border border-slate-200 bg-white overflow-hidden"
                >
                  <div className="px-4 py-2 bg-slate-100/80 border-b border-slate-200 flex items-center gap-2">
                    <User className="w-3.5 h-3.5 text-indigo-600 no-print" />
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-700">
                      {sec.heading}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2.5 p-4 text-xs">
                    {sec.fields.map((field, fIdx) => (
                      <div
                        key={fIdx}
                        className={field.label === 'Endereço' ? 'sm:col-span-2 lg:col-span-3' : ''}
                      >
                        <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                          {field.label}
                        </span>
                        <span className="text-slate-800 font-semibold break-words">
                          {field.value}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* Summary Metrics Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 p-4 sm:p-5 bg-slate-50/40 border-b border-slate-200 avoid-break">
              <div className="p-3.5 rounded-xl bg-white border border-red-200/80">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-red-600">
                  Parcelas Atrasadas
                </span>
                <p className="text-xl font-extrabold font-mono text-red-700 mt-1">
                  {activeOverdueReport.overdueRows.length}
                  <span className="text-xs font-normal text-slate-400 ml-1">
                    / {activeOverdueReport.summary.totalParcelas}
                  </span>
                </p>
                <span className="text-[10px] text-slate-500">
                  {activeOverdueReport.maiorAtrasoDias > 0
                    ? `Maior atraso: ${activeOverdueReport.maiorAtrasoDias} dia(s)`
                    : 'Sem atrasos registrados'}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-white border border-red-200/80">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-red-600">
                  Total em Atraso
                </span>
                <p className="text-xl font-extrabold font-mono text-red-700 mt-1">
                  {formatBRL(activeOverdueReport.totalAtrasado)}
                </p>
                <span className="text-[10px] text-slate-500">Comissões vencidas e não pagas</span>
              </div>

              <div className="p-3.5 rounded-xl bg-white border border-emerald-200/80">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                  Comissão Paga
                </span>
                <p className="text-xl font-extrabold font-mono text-emerald-800 mt-1">
                  {formatBRL(activeOverdueReport.comissaoPaga)}
                </p>
                <span className="text-[10px] text-slate-500">
                  de {formatBRL(activeOverdueReport.comissaoTotal)} total
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-white border border-indigo-200/80">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-indigo-700">
                  Comissões Devidas (Total)
                </span>
                <p className="text-xl font-extrabold font-mono text-indigo-950 mt-1">
                  {formatBRL(activeOverdueReport.comissoesDevidas)}
                </p>
                <span className="text-[10px] text-slate-500">Atrasadas + a vencer</span>
              </div>
            </div>

            {/* Overdue Installments Table */}
            {activeOverdueReport.overdueRows.length === 0 ? (
              <div className="p-12 text-center space-y-2.5">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <h4 className="text-sm font-bold text-slate-800">
                  Nenhuma parcela atrasada nesta proposta
                </h4>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Todas as parcelas de comissão com vencimento anterior a hoje estão quitadas para a unidade{' '}
                  <strong>{activeOverdueReport.summary.unidade}</strong>.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs table-print">
                  <thead className="bg-red-50/60 border-b border-red-200/80">
                    <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
                      <th className="py-3 px-4 w-24">Parcela</th>
                      <th className="py-3 px-4">Vencimento</th>
                      <th className="py-3 px-4 text-center text-red-700">Dias em Atraso</th>
                      <th className="py-3 px-4">Origem / Tipo</th>
                      <th className="py-3 px-4 text-right text-red-700">Valor da Parcela Atrasada</th>
                      <th className="py-3 px-4 text-right text-slate-500">Saldo Restante</th>
                      <th className="py-3 px-4 text-center no-print">Baixa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeOverdueReport.overdueRows.map((row) => (
                      <tr key={row.key} className="bg-red-50/15 hover:bg-red-50/35 transition-colors">
                        <td className="py-3 px-4 font-mono font-bold text-slate-700 whitespace-nowrap">
                          {row.numeroParcela}/{row.totalParcelasComissao}
                        </td>
                        <td className="py-3 px-4 font-mono font-bold text-red-700 whitespace-nowrap">
                          {row.vencimento}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-red-100 text-red-700">
                            {row.diasAtraso} {row.diasAtraso === 1 ? 'dia' : 'dias'}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-800">{row.tipo}</td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-red-700 whitespace-nowrap">
                          {formatBRL(row.valorComissao)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-slate-500 whitespace-nowrap">
                          {formatBRL(row.saldoRestante)}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap no-print">
                          <button
                            type="button"
                            onClick={() => handleTogglePaid(row)}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-bold transition-colors cursor-pointer"
                          >
                            Marcar Pago
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-red-50/70 border-t-2 border-red-200 font-bold text-slate-900">
                      <td colSpan={4} className="py-3.5 px-4 text-right text-[11px] uppercase tracking-wider text-red-800">
                        Total de Parcelas Atrasadas ({activeOverdueReport.overdueRows.length}):
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-red-800 whitespace-nowrap">
                        {formatBRL(activeOverdueReport.totalAtrasado)}
                      </td>
                      <td colSpan={2} />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Strictly Commission KPI Cards */}
      {!activeOverdueReport && subTab !== 'simulador' && subTab !== 'relatorio' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="glass-panel rounded-2xl p-5 flex flex-col justify-between border border-amber-200/80 bg-amber-50/20">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-widest text-amber-700">
                Total Comissões Parceladas
              </span>
              <Coins className="w-4 h-4 text-amber-600" />
            </div>
            <p className="text-2xl font-extrabold text-amber-900 font-mono mt-2">
              {formatBRL(kpis.totalComissao)}
            </p>
            <div className="flex items-center justify-between text-[11px] text-amber-800/75 mt-2">
              <span>{kpis.qtdTotal} parcela(s) de comissão</span>
              <span className="font-semibold">{filteredProposals.length} contrato(s)</span>
            </div>
          </div>

          <div className="glass-panel rounded-2xl p-5 flex flex-col justify-between border border-emerald-200/70 bg-emerald-50/20">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-600">
                Comissões Recebidas (Pagas)
              </span>
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            </div>
            <p className="text-2xl font-extrabold text-emerald-800 font-mono mt-2">
              {formatBRL(kpis.totalPago)}
            </p>
            <div className="mt-2 space-y-1">
              <div className="flex items-center justify-between text-[11px] text-emerald-700">
                <span>{kpis.qtdPagas} de {kpis.qtdTotal} pagas</span>
                <span className="font-mono font-bold">{kpis.pctQuitado}%</span>
              </div>
              <div className="w-full h-1.5 bg-emerald-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all"
                  style={{ width: `${kpis.pctQuitado}%` }}
                />
              </div>
            </div>
          </div>

          <div className="glass-panel rounded-2xl p-5 flex flex-col justify-between border border-indigo-200/70 bg-indigo-50/15">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-widest text-indigo-600">
                Comissões a Receber
              </span>
              <Clock className="w-4 h-4 text-indigo-500" />
            </div>
            <p className="text-2xl font-extrabold text-indigo-950 font-mono mt-2">
              {formatBRL(kpis.totalEmAberto)}
            </p>
            <div className="flex items-center justify-between text-[11px] text-slate-500 mt-2">
              <span>{kpis.qtdPendentes} parcela(s) pendente(s)</span>
              <span className="font-mono font-semibold text-indigo-600">
                {(100 - kpis.pctQuitado).toFixed(1)}% saldo
              </span>
            </div>
          </div>

          <div className={`glass-panel rounded-2xl p-5 flex flex-col justify-between border ${kpis.qtdAtrasadas > 0 ? 'border-red-200 bg-red-50/25' : 'border-slate-200/80'}`}>
            <div className="flex items-center justify-between">
              <span className={`text-[10px] font-bold uppercase tracking-widest ${kpis.qtdAtrasadas > 0 ? 'text-red-600' : 'text-slate-400'}`}>
                Comissões em Atraso
              </span>
              <AlertTriangle className={`w-4 h-4 ${kpis.qtdAtrasadas > 0 ? 'text-red-500' : 'text-slate-300'}`} />
            </div>
            <p className={`text-2xl font-extrabold font-mono mt-2 ${kpis.qtdAtrasadas > 0 ? 'text-red-700' : 'text-slate-900'}`}>
              {formatBRL(kpis.totalAtrasado)}
            </p>
            <div className="flex items-center justify-between text-[11px] mt-2">
              {kpis.qtdAtrasadas > 0 ? (
                <span className="font-bold text-red-600">
                  {kpis.qtdAtrasadas} parcela(s) vencida(s)
                </span>
              ) : (
                <span className="text-emerald-600 font-semibold">Nenhuma comissão em atraso</span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      {!activeOverdueReport && subTab !== 'simulador' && records.length > 0 && (
        <div className="glass-panel rounded-2xl p-4 border border-slate-200/80 no-print">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-3 items-center">
            <div className="lg:col-span-4 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filtrar nos parcelamentos por empreendimento, unidade, comprador..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none"
              />
            </div>

            <div className="lg:col-span-2">
              <select
                value={selectedEmpreendimento}
                onChange={(e) => setSelectedEmpreendimento(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none font-medium text-slate-700"
              >
                <option value="TODOS">Todos Empreendimentos</option>
                {availableEmpreendimentos.map((emp) => (
                  <option key={emp} value={emp}>{emp}</option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <select
                value={periodFilter}
                onChange={(e) => setPeriodFilter(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none font-medium text-slate-700"
              >
                <option value="TODOS">Todos Vencimentos</option>
                <option value="PROXIMOS_30">Próximos 30 dias</option>
                <option value="ATRASADAS_PERIODO">Somente Vencidas</option>
                {availableMonths.map((m) => (
                  <option key={m} value={m}>Mês {m}</option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as any)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none font-medium text-slate-700"
              >
                <option value="TODOS">Todos Status</option>
                <option value="PENDENTES">Pendentes</option>
                <option value="PAGAS">Pagas / Recebidas</option>
                <option value="ATRASADAS">Atrasadas</option>
              </select>
            </div>

            <div className="lg:col-span-2 flex items-center gap-2">
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none font-medium text-slate-700"
              >
                <option value="TODOS">Todas as Origens</option>
                {availableTypes.map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  title="Limpar filtros"
                  className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl transition-colors shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: COMISSÕES POR PROPOSTA */}
      {!activeOverdueReport && subTab === 'propostas' && (
        <div className="space-y-4">
          {filteredProposals.length === 0 ? (
            <div className="glass-panel rounded-2xl p-12 text-center space-y-3 border-2 border-dashed border-slate-200">
              <Filter className="w-10 h-10 text-slate-300 mx-auto" />
              <h3 className="text-base font-bold text-slate-800">Nenhum parcelamento de comissão cadastrado</h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {hasActiveFilters
                  ? 'Nenhum parcelamento de comissão corresponde aos filtros selecionados.'
                  : 'Pesquise uma proposta no campo acima para importar apenas o fluxo de parcelas da comissão ou monte um parcelamento no Simulador de Comissão.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {hasActiveFilters ? (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all cursor-pointer"
                  >
                    Limpar Filtros
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setSubTab('simulador')}
                      className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 transition-all cursor-pointer flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Novo Parcelamento de Comissão
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsImportDropdownOpen(true);
                        importSearchRef.current?.focus();
                      }}
                      className="px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-xl text-xs font-bold hover:bg-slate-50 transition-all cursor-pointer flex items-center gap-1.5"
                    >
                      <Search className="w-3.5 h-3.5" />
                      Pesquisar Proposta
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            filteredProposals.map((prop) => {
              const isExpanded = expandedRecordId === prop.record.id;
              const pctPaid = prop.totalParcelas > 0
                ? Math.round((prop.parcelasPagas / prop.totalParcelas) * 100)
                : 0;

              return (
                <div
                  key={prop.record.id}
                  className="glass-panel rounded-2xl border border-slate-200/80 overflow-hidden transition-all"
                >
                  <div
                    onClick={() => setExpandedRecordId(isExpanded ? null : prop.record.id)}
                    className="p-4 sm:p-5 hover:bg-slate-50/70 transition-colors cursor-pointer flex flex-col xl:flex-row xl:items-center justify-between gap-4"
                  >
                    <div className="flex items-start gap-3.5 min-w-0 flex-1">
                      <div className={`p-2.5 rounded-xl shrink-0 ${prop.parcelasAtrasadas > 0 ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'}`}>
                        <Coins className="w-5 h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-bold text-slate-900 truncate">
                            {prop.empreendimento}
                          </h3>
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-700 font-mono">
                            Unid. {prop.unidade}{prop.torre ? ` / ${prop.torre}` : ''}
                          </span>
                          {!prop.isViavel && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-red-100 text-red-700">
                              Saldo Não Alocado: {formatBRL(prop.saldoNaoAlocado)}
                            </span>
                          )}
                          {prop.parcelasAtrasadas > 0 && (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-red-50 text-red-700 border border-red-200">
                              {prop.parcelasAtrasadas} atrasada(s)
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5 truncate">
                          Comprador: <strong className="text-slate-700">{prop.comprador}</strong>
                          {prop.proximoVencimento ? (
                            <span className="ml-3 text-slate-400">
                              Próx. recebimento: <strong className="font-mono text-slate-600">{prop.proximoVencimento}</strong>
                            </span>
                          ) : null}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-4 shrink-0">
                      <div className="grid grid-cols-3 gap-4 sm:gap-6">
                        <div>
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-amber-600">
                            Comissão Total
                          </span>
                          <span className="text-sm font-bold text-amber-800 font-mono">
                            {formatBRL(prop.comissaoAlocada)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-emerald-600">
                            Recebido
                          </span>
                          <span className="text-sm font-bold text-emerald-700 font-mono">
                            {formatBRL(prop.valorComissaoPaga)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            Parcelas Comissão
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-bold text-slate-800 font-mono">
                              {prop.parcelasPagas}/{prop.totalParcelas}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400">({pctPaid}%)</span>
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-end gap-1.5 no-print" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setOverdueReportRecordId(prop.record.id)}
                          title="Relatório de Parcelas Atrasadas desta proposta"
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer flex items-center gap-1 border ${
                            prop.parcelasAtrasadas > 0
                              ? 'bg-red-50 hover:bg-red-100 text-red-700 border-red-200'
                              : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200'
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Relatório{prop.parcelasAtrasadas > 0 ? ` (${prop.parcelasAtrasadas})` : ''}
                        </button>
                        <button
                          type="button"
                          onClick={() => openLinkedOrCreate(prop.record, 'extract')}
                          title="Abrir na Extração"
                          className="p-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg transition-colors cursor-pointer"
                        >
                          <FileText className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openLinkedOrCreate(prop.record, 'rateio')}
                          title="Abrir no Rateio"
                          className="p-2 bg-purple-50 hover:bg-purple-100 text-purple-700 rounded-lg transition-colors cursor-pointer"
                        >
                          <Workflow className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleExportCSV(
                              prop.rows,
                              `comissoes_${prop.empreendimento.replace(/\s+/g, '_').toLowerCase()}_unid_${prop.unidade}`
                            )
                          }
                          title="Exportar CSV das comissões"
                          className="p-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg transition-colors cursor-pointer"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteRecord(prop.record.id)}
                          title="Remover este parcelamento"
                          className="p-2 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedRecordId(isExpanded ? null : prop.record.id)}
                          className="p-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg transition-colors cursor-pointer"
                          title={isExpanded ? 'Recolher parcelas' : 'Ver parcelas de comissão'}
                        >
                          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-slate-200 bg-white">
                      <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-600 uppercase tracking-wider text-[10px]">
                          Cronograma Exclusivo de Comissões — {prop.totalParcelas} parcela(s)
                        </span>
                        <div className="flex items-center gap-4 font-mono text-[11px]">
                          <span className="text-emerald-700 font-semibold">
                            Recebido: {formatBRL(prop.valorComissaoPaga)}
                          </span>
                          <span className="text-amber-700 font-semibold">
                            A Receber: {formatBRL(prop.valorComissaoEmAberto)}
                          </span>
                        </div>
                      </div>

                      <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead className="sticky top-0 bg-slate-50 z-10 border-b border-slate-200">
                            <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                              <th className="py-2.5 px-4 w-20">Parcela</th>
                              <th className="py-2.5 px-4">Vencimento</th>
                              <th className="py-2.5 px-4">Origem / Tipo</th>
                              <th className="py-2.5 px-4 text-right text-amber-700">Valor da Comissão</th>
                              <th className="py-2.5 px-4 text-right text-slate-500">Saldo Restante</th>
                              <th className="py-2.5 px-4 text-center">Status</th>
                              <th className="py-2.5 px-4 text-center no-print">Baixa</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {prop.rows.length === 0 ? (
                              <tr>
                                <td colSpan={7} className="py-8 text-center text-slate-400 italic">
                                  Nenhuma parcela com retenção de comissão encontrada nesta proposta.
                                </td>
                              </tr>
                            ) : (
                              prop.rows.map((row) => (
                                <tr
                                  key={row.key}
                                  className={`transition-colors ${
                                    row.pago
                                      ? 'bg-emerald-50/30 hover:bg-emerald-50/50'
                                      : row.atrasada
                                        ? 'bg-red-50/30 hover:bg-red-50/50'
                                        : 'hover:bg-slate-50/70'
                                  }`}
                                >
                                  <td className="py-2.5 px-4 font-mono text-slate-500 font-semibold">
                                    {row.numeroParcela}/{row.totalParcelasComissao}
                                  </td>
                                  <td className="py-2.5 px-4 font-mono font-semibold text-slate-800">
                                    {row.vencimento}
                                  </td>
                                  <td className="py-2.5 px-4 font-medium text-slate-700">{row.tipo}</td>
                                  <td className="py-2.5 px-4 text-right font-mono font-bold text-amber-800">
                                    {formatBRL(row.valorComissao)}
                                  </td>
                                  <td className="py-2.5 px-4 text-right font-mono text-slate-500">
                                    {formatBRL(row.saldoRestante)}
                                  </td>
                                  <td className="py-2.5 px-4 text-center">
                                    {row.pago ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                                        <CheckCircle2 className="w-3 h-3" />
                                        Pago
                                      </span>
                                    ) : row.atrasada ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700">
                                        <AlertTriangle className="w-3 h-3" />
                                        Atrasada
                                      </span>
                                    ) : row.venceEmBreve ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                                        <Clock className="w-3 h-3" />
                                        Vence em breve
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">
                                        A vencer
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-4 text-center no-print">
                                    <button
                                      type="button"
                                      onClick={() => handleTogglePaid(row)}
                                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                                        row.pago
                                          ? 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                                          : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs'
                                      }`}
                                    >
                                      {row.pago ? 'Estornar' : 'Marcar Pago'}
                                    </button>
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                          {prop.rows.length > 0 && (
                            <tfoot>
                              <tr className="bg-amber-50/40 border-t-2 border-amber-200/70 font-bold text-slate-900">
                                <td colSpan={3} className="py-3 px-4 text-right text-[11px] uppercase tracking-wider text-slate-600">
                                  Total da Comissão ({prop.totalParcelas} parcelas):
                                </td>
                                <td className="py-3 px-4 text-right font-mono text-amber-900">
                                  {formatBRL(prop.comissaoAlocada)}
                                </td>
                                <td className="py-3 px-4 text-right font-mono text-emerald-700">
                                  {prop.isViavel ? 'R$ 0,00 (Quitado)' : formatBRL(prop.saldoNaoAlocado)}
                                </td>
                                <td colSpan={2} />
                              </tr>
                            </tfoot>
                          )}
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: AGENDA CRONOLÓGICA DE COMISSÕES */}
      {!activeOverdueReport && subTab === 'agenda' && (
        <div className="glass-panel rounded-2xl border border-slate-200/80 overflow-hidden">
          <div className="p-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-slate-50/50">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-amber-600" />
              Agenda Cronológica de Parcelas de Comissão ({filteredRows.length})
            </h3>
            <span className="text-[11px] text-slate-500 font-mono">
              Somente parcelas com comissão a receber/recebida
            </span>
          </div>

          <div className="overflow-x-auto max-h-[620px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 z-10 border-b border-slate-200">
                <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Vencimento</th>
                  <th className="py-3 px-4">Empreendimento / Unidade</th>
                  <th className="py-3 px-4">Comprador</th>
                  <th className="py-3 px-4">Parcela / Origem</th>
                  <th className="py-3 px-4 text-right text-amber-700">Valor da Comissão</th>
                  <th className="py-3 px-4 text-right text-slate-500">Saldo Restante</th>
                  <th className="py-3 px-4 text-center">Status</th>
                  <th className="py-3 px-4 text-center no-print">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-slate-400 italic">
                      Nenhuma parcela de comissão cadastrada.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => (
                    <tr
                      key={row.key}
                      className={`transition-colors ${
                        row.pago
                          ? 'bg-emerald-50/30 hover:bg-emerald-50/50'
                          : row.atrasada
                            ? 'bg-red-50/30 hover:bg-red-50/50'
                            : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="py-2.5 px-4 font-mono font-bold text-slate-800 whitespace-nowrap">
                        {row.vencimento}
                      </td>
                      <td className="py-2.5 px-4">
                        <p className="font-semibold text-slate-800">{row.empreendimento}</p>
                        <p className="text-[10px] text-slate-400 font-mono">
                          Unid. {row.unidade}{row.torre ? ` • ${row.torre}` : ''}
                        </p>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 max-w-[200px] truncate" title={row.comprador}>
                        {row.comprador}
                      </td>
                      <td className="py-2.5 px-4">
                        <span className="font-medium text-slate-800">{row.tipo}</span>
                        <span className="ml-1.5 text-[10px] font-mono text-slate-400">
                          ({row.numeroParcela}/{row.totalParcelasComissao})
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold text-amber-800">
                        {formatBRL(row.valorComissao)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-slate-500">
                        {formatBRL(row.saldoRestante)}
                      </td>
                      <td className="py-2.5 px-4 text-center whitespace-nowrap">
                        {row.pago ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                            <CheckCircle2 className="w-3 h-3" />
                            Pago
                          </span>
                        ) : row.atrasada ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700">
                            <AlertTriangle className="w-3 h-3" />
                            Atrasada
                          </span>
                        ) : row.venceEmBreve ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                            <Clock className="w-3 h-3" />
                            Próx. 7 dias
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">
                            Pendente
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-center whitespace-nowrap no-print">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleTogglePaid(row)}
                            className={`px-2 py-1 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                              row.pago
                                ? 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            }`}
                          >
                            {row.pago ? 'Estornar' : 'Pagar'}
                          </button>
                          <button
                            type="button"
                            onClick={() => openLinkedOrCreate(row.record, 'extract')}
                            title="Abrir Proposta"
                            className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors cursor-pointer"
                          >
                            <FileText className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {filteredRows.length > 0 && (
                <tfoot>
                  <tr className="bg-amber-50/40 border-t-2 border-amber-200/70 font-bold text-slate-900">
                    <td colSpan={4} className="py-3 px-4 text-right text-[11px] uppercase tracking-wider text-slate-600">
                      Total Filtrado ({filteredRows.length} parcelas de comissão):
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-amber-900">{formatBRL(kpis.totalComissao)}</td>
                    <td colSpan={3} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: RELATÓRIO DE COMISSÕES (CONSOLIDADO POR UNIDADE) */}
      {!activeOverdueReport && subTab === 'relatorio' && (
        <div className="space-y-5">
          {/* Report Summary KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 avoid-break">
            <div className="glass-panel rounded-2xl p-5 border border-amber-200/80 bg-amber-50/20">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-widest text-amber-700">
                  Comissão Total
                </span>
                <Coins className="w-4 h-4 text-amber-600" />
              </div>
              <p className="text-2xl font-extrabold text-amber-900 font-mono mt-2">
                {formatBRL(commissionReportData.totalComissao)}
              </p>
              <p className="text-[11px] text-amber-800/75 mt-1.5">
                {commissionReportData.items.length} unidade(s) no relatório
              </p>
            </div>

            <div className="glass-panel rounded-2xl p-5 border border-emerald-200/80 bg-emerald-50/20">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-widest text-emerald-700">
                  Comissão Paga
                </span>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              </div>
              <p className="text-2xl font-extrabold text-emerald-800 font-mono mt-2">
                {formatBRL(commissionReportData.totalPago)}
              </p>
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-emerald-700">
                <span>{commissionReportData.qtdQuitadas} unidade(s) quitada(s)</span>
                <span className="font-mono font-bold">{commissionReportData.pctGeralPago}%</span>
              </div>
            </div>

            <div className={`glass-panel rounded-2xl p-5 border ${commissionReportData.qtdAtrasadas > 0 ? 'border-red-200 bg-red-50/20' : 'border-indigo-200/80 bg-indigo-50/15'}`}>
              <div className="flex items-center justify-between">
                <span className={`text-[10px] font-bold uppercase tracking-widest ${commissionReportData.qtdAtrasadas > 0 ? 'text-red-700' : 'text-indigo-700'}`}>
                  Comissões Devidas
                </span>
                <Clock className={`w-4 h-4 ${commissionReportData.qtdAtrasadas > 0 ? 'text-red-500' : 'text-indigo-500'}`} />
              </div>
              <p className={`text-2xl font-extrabold font-mono mt-2 ${commissionReportData.qtdAtrasadas > 0 ? 'text-red-700' : 'text-indigo-950'}`}>
                {formatBRL(commissionReportData.totalDevido)}
              </p>
              <div className="mt-1.5 flex items-center justify-between text-[11px]">
                <span className={commissionReportData.qtdAtrasadas > 0 ? 'text-red-600 font-semibold' : 'text-slate-500'}>
                  {commissionReportData.qtdAtrasadas > 0
                    ? `${commissionReportData.qtdAtrasadas} unidade(s) com atraso`
                    : 'Saldo pendente a receber'}
                </span>
                <span className="font-mono font-bold text-indigo-700">
                  {(100 - commissionReportData.pctGeralPago).toFixed(1)}%
                </span>
              </div>
            </div>
          </div>

          {/* Consolidated Print-Ready Commission Report Table */}
          <div className="glass-panel rounded-2xl border border-slate-200/80 overflow-hidden bg-white">
            <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 header-print">
              <div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-slate-900 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-amber-600 no-print" />
                  Relatório de Comissões por Unidade
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Emitido em {new Date().toLocaleDateString('pt-BR')} às {new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                  {selectedEmpreendimento !== 'TODOS' ? ` • Empreendimento: ${selectedEmpreendimento}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 no-print">
                <button
                  type="button"
                  onClick={handleExportCommissionReportCSV}
                  disabled={commissionReportData.items.length === 0}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Exportar CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrintCurrentView}
                  disabled={commissionReportData.items.length === 0}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Imprimir Relatório
                </button>
              </div>
            </div>

            {commissionReportData.items.length === 0 ? (
              <div className="p-12 text-center space-y-3">
                <FileSpreadsheet className="w-10 h-10 text-slate-300 mx-auto" />
                <h4 className="text-sm font-bold text-slate-800">Nenhuma unidade para exibir no relatório</h4>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  {hasActiveFilters
                    ? 'Nenhuma unidade corresponde aos filtros ativos.'
                    : 'Pesquise e importe propostas no campo acima ou crie um parcelamento de comissão no simulador para gerar o relatório.'}
                </p>
                <div className="flex items-center justify-center gap-2 pt-1 no-print">
                  {hasActiveFilters ? (
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 cursor-pointer"
                    >
                      Limpar Filtros
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setIsImportDropdownOpen(true);
                        importSearchRef.current?.focus();
                      }}
                      className="px-4 py-2 bg-indigo-600 text-white rounded-xl text-xs font-bold hover:bg-indigo-700 cursor-pointer flex items-center gap-1.5"
                    >
                      <Search className="w-3.5 h-3.5" />
                      Pesquisar Proposta
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs table-print">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-600">
                      <th className="py-3 px-4">Unidade</th>
                      <th className="py-3 px-4">Empreendimento / Comprador</th>
                      <th className="py-3 px-4 text-right text-amber-800">Comissão Total</th>
                      <th className="py-3 px-4 text-right text-emerald-700">Comissão Paga</th>
                      <th className="py-3 px-4 text-right text-indigo-800">Comissões Devidas</th>
                      <th className="py-3 px-4 text-center">Situação</th>
                      <th className="py-3 px-4 text-center no-print">Parcelas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {commissionReportData.items.map((item) => (
                      <tr
                        key={item.id}
                        className={`transition-colors ${
                          item.status === 'QUITADA'
                            ? 'bg-emerald-50/25 hover:bg-emerald-50/45'
                            : item.status === 'ATRASADA'
                              ? 'bg-red-50/25 hover:bg-red-50/45'
                              : 'hover:bg-slate-50/70'
                        }`}
                      >
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="font-mono font-bold text-slate-900">
                            Unid. {item.unidade}
                          </span>
                          {item.torre && (
                            <span className="ml-1.5 text-[10px] font-mono text-slate-500">
                              / {item.torre}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-800">{item.empreendimento}</p>
                          <p className="text-[11px] font-medium text-slate-700 truncate max-w-[280px]" title={item.comprador}>
                            {item.comprador}
                          </p>
                          {(item.cpf || item.telefone || item.email) && (
                            <p className="text-[10px] text-slate-500 font-mono mt-0.5 truncate max-w-[300px]" title={`${item.cpf} ${item.telefone} ${item.email}`}>
                              {[
                                item.cpf ? `CPF: ${item.cpf}` : '',
                                item.telefone ? `Tel: ${item.telefone}` : '',
                                item.email || ''
                              ]
                                .filter(Boolean)
                                .join(' • ')}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-amber-900 whitespace-nowrap">
                          {formatBRL(item.comissaoTotal)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono whitespace-nowrap">
                          <span className="font-bold text-emerald-700">{formatBRL(item.comissaoPaga)}</span>
                          <span className="block text-[10px] text-slate-400">
                            {item.parcelasPagas}/{item.totalParcelas} parc. ({item.pctPago}%)
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono whitespace-nowrap">
                          <span
                            className={`font-bold ${
                              item.comissoesDevidas <= 0.01
                                ? 'text-slate-400'
                                : item.status === 'ATRASADA'
                                  ? 'text-red-700'
                                  : 'text-indigo-900'
                            }`}
                          >
                            {formatBRL(item.comissoesDevidas)}
                          </span>
                          {item.proximoVencimento && item.comissoesDevidas > 0.01 && (
                            <span className="block text-[10px] text-slate-400">
                              Próx.: {item.proximoVencimento}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          {item.status === 'QUITADA' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                              <CheckCircle2 className="w-3 h-3 no-print" />
                              Quitada
                            </span>
                          ) : item.status === 'ATRASADA' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700">
                              <AlertTriangle className="w-3 h-3 no-print" />
                              Com Atraso ({item.parcelasAtrasadas})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">
                              <Clock className="w-3 h-3 no-print" />
                              Em Aberto
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap no-print">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setOverdueReportRecordId(item.id)}
                              title="Relatório de Parcelas Atrasadas desta proposta"
                              className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors cursor-pointer ${
                                item.parcelasAtrasadas > 0
                                  ? 'bg-red-50 hover:bg-red-100 text-red-700 border border-red-200'
                                  : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200'
                              }`}
                            >
                              Atrasadas{item.parcelasAtrasadas > 0 ? ` (${item.parcelasAtrasadas})` : ''}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setExpandedRecordId(item.id);
                                setSubTab('propostas');
                              }}
                              className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-[10px] font-bold transition-colors cursor-pointer"
                            >
                              Ver Parcelas
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100/90 border-t-2 border-slate-300 font-bold text-slate-900">
                      <td colSpan={2} className="py-3.5 px-4 text-right text-[11px] uppercase tracking-wider text-slate-700">
                        Total Geral ({commissionReportData.items.length} unidade{commissionReportData.items.length === 1 ? '' : 's'}):
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-amber-900 whitespace-nowrap">
                        {formatBRL(commissionReportData.totalComissao)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-emerald-800 whitespace-nowrap">
                        {formatBRL(commissionReportData.totalPago)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-indigo-950 whitespace-nowrap">
                        {formatBRL(commissionReportData.totalDevido)}
                      </td>
                      <td className="py-3.5 px-4 text-center font-mono text-[11px] text-slate-700">
                        {commissionReportData.pctGeralPago}% pago
                      </td>
                      <td className="no-print" />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: SIMULADOR DE PARCELAMENTO DE COMISSÃO */}
      {!activeOverdueReport && subTab === 'simulador' && (
        <div className="space-y-6">
          <div className="glass-panel rounded-2xl p-6 border border-slate-200/80 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Calculator className="w-5 h-5 text-indigo-600" />
                  Simulador de Parcelamento de Comissões
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Defina exclusivamente as parcelas de recebimento da comissão e concilie com o valor total acordado.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {simPayments.length > 0 && (
                  <button
                    type="button"
                    onClick={clearSimulator}
                    className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-xl text-xs font-bold transition-all cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Limpar
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSaveSimulatorToParcelamentos}
                  disabled={simPayments.length === 0 || simSomaParcelas <= 0}
                  className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-sm transition-all cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Salvar nos Parcelamentos
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onCreateProposalFromSimulator({
                      empreendimento: simEmpreendimento,
                      unidade: simUnidade,
                      torre: simTorre,
                      comprador: simComprador,
                      valorTotalProposta: simValorImovel > 0 ? simValorImovel : simSomaParcelas,
                      percentualComissao: simPercentualComissao,
                      payments: simPayments
                    })
                  }
                  disabled={simPayments.length === 0 || simSomaParcelas <= 0}
                  className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-100 transition-all cursor-pointer disabled:opacity-50"
                >
                  <span>Enviar para Extração</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Simulator Header Parameters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Empreendimento
                </label>
                <input
                  type="text"
                  list="sim-empreendimentos-list"
                  value={simEmpreendimento}
                  onChange={(e) => setSimEmpreendimento(e.target.value)}
                  placeholder="Selecione ou digite..."
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none"
                />
                <datalist id="sim-empreendimentos-list">
                  {empreendimentos.map((e) => (
                    <option key={e.id} value={e.nome} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Unidade
                </label>
                <input
                  type="text"
                  value={simUnidade}
                  onChange={(e) => setSimUnidade(e.target.value)}
                  placeholder="Ex: 402"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Comprador
                </label>
                <input
                  type="text"
                  value={simComprador}
                  onChange={(e) => setSimComprador(e.target.value)}
                  placeholder="Nome do cliente"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  VGV Referência (Opcional)
                </label>
                <input
                  type="number"
                  step="any"
                  value={simValorImovel || ''}
                  onChange={(e) => {
                    const vgv = Math.max(0, parseFloat(e.target.value) || 0);
                    setSimValorImovel(vgv);
                    if (vgv > 0) {
                      setSimValorComissaoAlvo(Number(((vgv * simPercentualComissao) / 100).toFixed(2)));
                    }
                  }}
                  placeholder="0,00"
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Taxa (%)
                </label>
                <input
                  type="number"
                  step="0.1"
                  value={simPercentualComissao}
                  onChange={(e) => {
                    const perc = Math.max(0, parseFloat(e.target.value) || 0);
                    setSimPercentualComissao(perc);
                    if (simValorImovel > 0) {
                      setSimValorComissaoAlvo(Number(((simValorImovel * perc) / 100).toFixed(2)));
                    }
                  }}
                  className="w-full px-3 py-2 text-xs font-mono font-bold text-indigo-700 bg-white border border-slate-200 rounded-xl focus:border-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-amber-700 mb-1">
                  Comissão Total Alvo (R$)
                </label>
                <input
                  type="number"
                  step="any"
                  value={simValorComissaoAlvo || ''}
                  onChange={(e) => setSimValorComissaoAlvo(Math.max(0, parseFloat(e.target.value) || 0))}
                  placeholder="0,00"
                  className="w-full px-3 py-2 text-xs font-mono font-bold text-amber-800 bg-amber-50/40 border border-amber-300 rounded-xl focus:border-amber-500 outline-none"
                />
              </div>
            </div>

            {/* Editable Commission Installment Series Table */}
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 px-3 w-20">Qtd</th>
                    <th className="py-2.5 px-3">Descrição / Origem da Comissão</th>
                    <th className="py-2.5 px-3">Valor da Parcela (Comissão R$)</th>
                    <th className="py-2.5 px-3">1º Vencimento</th>
                    <th className="py-2.5 px-3 text-right">Total da Série</th>
                    <th className="py-2.5 px-3 text-center w-12">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {simPayments.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400 italic">
                        Nenhuma parcela de comissão adicionada. Clique em "Adicionar Parcela de Comissão" abaixo para começar.
                      </td>
                    </tr>
                  ) : (
                    simPayments.map((p, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/50">
                        <td className="py-2 px-3">
                          <input
                            type="number"
                            min={1}
                            value={p.quantidade}
                            onChange={(e) => updateSimRow(idx, 'quantidade', e.target.value)}
                            className="w-16 px-2 py-1 font-mono border border-slate-200 rounded-lg focus:border-indigo-500 outline-none"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={p.tipo}
                            onChange={(e) => updateSimRow(idx, 'tipo', e.target.value)}
                            placeholder="Ex: Ato, Mensal, Intermediária..."
                            className="w-full min-w-[180px] px-2 py-1 font-medium border border-slate-200 rounded-lg focus:border-indigo-500 outline-none"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="number"
                            step="any"
                            min={0}
                            value={p.valorUnitario || ''}
                            onChange={(e) => updateSimRow(idx, 'valorUnitario', e.target.value)}
                            placeholder="0,00"
                            className="w-36 px-2 py-1 font-mono font-semibold text-amber-800 border border-slate-200 rounded-lg focus:border-amber-500 outline-none"
                          />
                        </td>
                        <td className="py-2 px-3">
                          <input
                            type="text"
                            value={p.vencimento}
                            onChange={(e) => updateSimRow(idx, 'vencimento', e.target.value)}
                            placeholder="DD/MM/AAAA"
                            className="w-28 px-2 py-1 font-mono border border-slate-200 rounded-lg focus:border-indigo-500 outline-none"
                          />
                        </td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-amber-900">
                          {formatBRL(p.valorTotal)}
                        </td>
                        <td className="py-2 px-3 text-center">
                          <button
                            type="button"
                            onClick={() => removeSimRow(idx)}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                            title="Remover linha"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-50 border-t border-slate-200">
                    <td colSpan={6} className="p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <button
                          type="button"
                          onClick={addSimRow}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-indigo-50 text-indigo-600 border border-indigo-200 rounded-lg text-xs font-bold transition-all cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Adicionar Parcela de Comissão
                        </button>
                        <div className="flex flex-wrap items-center gap-4 text-xs font-mono">
                          <span>
                            Soma das Parcelas: <strong className="text-amber-900">{formatBRL(simSomaParcelas)}</strong>
                          </span>
                          {simValorComissaoAlvo > 0 && (
                            <span className={Math.abs(simDiferencaComissao) < 0.01 ? 'text-emerald-600 font-bold' : 'text-amber-700 font-bold'}>
                              {Math.abs(simDiferencaComissao) < 0.01
                                ? '✓ 100% Conciliado com a Comissão'
                                : `Diferença: ${formatBRL(simDiferencaComissao)}`}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {simExpandedRows.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-[380px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 z-10 border-b border-slate-200">
                    <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      <th className="py-2.5 px-4 w-20">Parcela</th>
                      <th className="py-2.5 px-4">Vencimento</th>
                      <th className="py-2.5 px-4">Origem / Descrição</th>
                      <th className="py-2.5 px-4 text-right text-amber-700">Valor da Comissão</th>
                      <th className="py-2.5 px-4 text-right text-slate-500">Saldo Restante</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {simExpandedRows.map((row) => (
                      <tr key={row.numero} className="hover:bg-slate-50/70">
                        <td className="py-2 px-4 font-mono text-slate-500">
                          {row.numero}/{simExpandedRows.length}
                        </td>
                        <td className="py-2 px-4 font-mono font-semibold text-slate-700">{row.vencimento}</td>
                        <td className="py-2 px-4 font-medium text-slate-800">{row.tipo}</td>
                        <td className="py-2 px-4 text-right font-mono font-bold text-amber-800">
                          {formatBRL(row.valorComissao)}
                        </td>
                        <td className="py-2 px-4 text-right font-mono text-slate-500">
                          {formatBRL(row.saldoRestante)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* A4 Print Preview & PDF Modal (works reliably inside iframes and standalone browsers) */}
      {printPreview && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 no-print"
          onClick={() => setPrintPreview(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Toolbar */}
            <div className="px-5 py-3.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5">
                <Printer className="w-4 h-4 text-amber-400" />
                <div>
                  <h4 className="text-sm font-bold leading-tight">
                    Pré-visualização de Impressão (A4)
                  </h4>
                  <p className="text-[11px] text-slate-300">
                    Use "Imprimir Agora" ou baixe o PDF pronto para impressão caso o navegador bloqueie a caixa de impressão.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => triggerHiddenIframePrint(printPreview)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 bg-white hover:bg-slate-100 text-slate-900 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Imprimir Agora
                </button>
                <button
                  type="button"
                  onClick={() => downloadReportPDF(printPreview)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 bg-amber-500 hover:bg-amber-600 text-slate-950 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar PDF (A4)
                </button>
                <button
                  type="button"
                  onClick={() => setPrintPreview(null)}
                  title="Fechar pré-visualização"
                  className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* A4 Sheet Content Preview */}
            <div className="p-6 overflow-y-auto bg-slate-100 flex-1">
              <div className="bg-white border border-slate-300 shadow-sm p-6 sm:p-8 mx-auto max-w-[920px] space-y-5 text-slate-900">
                <div className="border-b-2 border-slate-900 pb-3 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                  <div>
                    <h2 className="text-base sm:text-lg font-extrabold uppercase tracking-wide text-slate-900">
                      {printPreview.title}
                    </h2>
                    <p className="text-xs text-slate-500">{printPreview.subtitle}</p>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">
                    Emitido em {printPreview.generatedAt}
                  </span>
                </div>

                {printPreview.meta.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs bg-slate-50 border border-slate-200 px-3.5 py-2 rounded-lg">
                    {printPreview.meta.map((m, idx) => (
                      <span key={idx}>
                        <strong className="text-slate-700">{m.label}:</strong>{' '}
                        <span className="text-slate-900">{m.value}</span>
                      </span>
                    ))}
                  </div>
                )}

                {printPreview.clientSections && printPreview.clientSections.length > 0 && (
                  <div className="space-y-3">
                    {printPreview.clientSections.map((sec, sIdx) => (
                      <div key={sIdx} className="border border-slate-400 rounded-lg overflow-hidden">
                        <div className="bg-slate-200 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-900 border-b border-slate-400">
                          {sec.heading}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-4 gap-y-2 p-3 text-xs">
                          {sec.fields.map((field, fIdx) => (
                            <div
                              key={fIdx}
                              className={field.label === 'Endereço' ? 'sm:col-span-3' : ''}
                            >
                              <span className="block text-[9px] font-bold uppercase tracking-wider text-slate-500">
                                {field.label}
                              </span>
                              <span className="text-slate-900 font-semibold break-words">
                                {field.value}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {printPreview.kpis.length > 0 && (
                  <div
                    className={`grid grid-cols-1 sm:grid-cols-2 ${
                      printPreview.kpis.length === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-4'
                    } gap-3`}
                  >
                    {printPreview.kpis.map((kpi, idx) => (
                      <div key={idx} className="border border-slate-300 rounded-lg p-3 bg-slate-50/50">
                        <span className="block text-[9px] font-bold uppercase tracking-wider text-slate-500">
                          {kpi.label}
                        </span>
                        <p
                          className={`text-base font-extrabold font-mono mt-1 ${
                            kpi.tone === 'red'
                              ? 'text-red-700'
                              : kpi.tone === 'emerald'
                                ? 'text-emerald-700'
                                : kpi.tone === 'amber'
                                  ? 'text-amber-800'
                                  : 'text-slate-900'
                          }`}
                        >
                          {kpi.value}
                        </p>
                        {kpi.note && (
                          <span className="block text-[10px] text-slate-500 mt-0.5">{kpi.note}</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse border border-slate-800 font-mono text-[11px]">
                    <thead>
                      <tr className="bg-slate-200 text-slate-900">
                        {printPreview.columns.map((col, idx) => (
                          <th
                            key={idx}
                            className={`border border-slate-700 px-2.5 py-2 font-bold uppercase text-[10px] ${
                              col.align === 'right'
                                ? 'text-right'
                                : col.align === 'center'
                                  ? 'text-center'
                                  : 'text-left'
                            }`}
                          >
                            {col.header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {printPreview.rows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={printPreview.columns.length}
                            className="border border-slate-700 px-3 py-6 text-center text-slate-500 font-sans"
                          >
                            {printPreview.emptyMessage || 'Nenhum registro encontrado.'}
                          </td>
                        </tr>
                      ) : (
                        printPreview.rows.map((row, rIdx) => (
                          <tr key={rIdx} className={rIdx % 2 === 1 ? 'bg-slate-50/60' : 'bg-white'}>
                            {row.map((cell, cIdx) => (
                              <td
                                key={cIdx}
                                className={`border border-slate-600 px-2.5 py-1.5 ${
                                  printPreview.columns[cIdx]?.align === 'right'
                                    ? 'text-right'
                                    : printPreview.columns[cIdx]?.align === 'center'
                                      ? 'text-center'
                                      : 'text-left'
                                }`}
                              >
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))
                      )}
                    </tbody>
                    {printPreview.footerRow && (
                      <tfoot>
                        <tr className="bg-slate-100 font-bold border-t-2 border-slate-900">
                          {printPreview.footerRow.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className={`border border-slate-700 px-2.5 py-2 ${
                                printPreview.columns[cIdx]?.align === 'right'
                                  ? 'text-right'
                                  : printPreview.columns[cIdx]?.align === 'center'
                                    ? 'text-center'
                                    : 'text-left'
                              }`}
                            >
                              {cell}
                            </td>
                          ))}
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </motion.div>
  );
};
