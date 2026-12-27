import ExcelJS from 'exceljs';
import { SavedExtraction } from '../types';

export function parseFlexibleDate(str: string | null | undefined): Date | null {
  if (!str) return null;
  const s = String(str).trim();
  if (!s) return null;

  const brMatch = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (brMatch) {
    const day = parseInt(brMatch[1], 10);
    const month = parseInt(brMatch[2], 10) - 1;
    const year = parseInt(brMatch[3], 10);
    const d = new Date(year, month, day);
    return isNaN(d.getTime()) ? null : d;
  }

  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10) - 1;
    const day = parseInt(isoMatch[3], 10);
    const d = new Date(year, month, day);
    return isNaN(d.getTime()) ? null : d;
  }

  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

export function getProposalDate(ext: any): Date {
  if (!ext) return new Date();
  const candidates = [
    ext.data_entrada,
    ext.created_at,
    ext.data_proposta,
    ext.dataProposta,
    ext.data_venda,
    ext.data
  ];
  for (const c of candidates) {
    if (c) {
      const d = parseFlexibleDate(c);
      if (d && !isNaN(d.getTime())) return d;
    }
  }
  if (ext.payments && ext.payments.length > 0 && ext.payments[0]?.vencimento) {
    const d = parseFlexibleDate(ext.payments[0].vencimento);
    if (d && !isNaN(d.getTime())) return d;
  }
  return new Date();
}

export async function exportDashboardToExcel(
  extractions: SavedExtraction[],
  dateFilterLabel: string = 'Geral'
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Secretaria de Vendas - R&J Imóveis';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Dashboard de Extrações', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  sheet.columns = [
    { header: 'Data', key: 'data', width: 14 },
    { header: 'Empreendimento', key: 'empreendimento', width: 28 },
    { header: 'Torre', key: 'torre', width: 12 },
    { header: 'Unidade', key: 'unidade', width: 14 },
    { header: 'Corretor 1', key: 'corretor1', width: 22 },
    { header: 'Corretor 2', key: 'corretor2', width: 22 },
    { header: 'Comprador', key: 'comprador', width: 32 },
    { header: 'CPF', key: 'cpf', width: 18 },
    { header: 'Telefone', key: 'telefone', width: 18 },
    { header: 'E-mail', key: 'email', width: 28 },
    { header: 'Cidade', key: 'cidade', width: 20 },
    { header: 'Estado', key: 'estado', width: 10 },
    { header: 'Valor Total Proposta (R$)', key: 'valorTotal', width: 24 },
    { header: 'PROPOSTA', key: 'propostaStatus', width: 22 },
    { header: 'CVC', key: 'cvcStatus', width: 16 },
    { header: 'CORRETAGEM', key: 'corretagemStatus', width: 18 },
    { header: 'FORMA DE PAGTO', key: 'formaPagamento', width: 22 },
    { header: 'Status', key: 'status', width: 16 },
    { header: 'Informações Adicionais', key: 'infoAdicionais', width: 35 }
  ];

  const headerRow = sheet.getRow(1);
  headerRow.height = 26;
  headerRow.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '0F172A' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'CBD5E1' } },
    left: { style: 'thin', color: { argb: 'CBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'CBD5E1' } },
    right: { style: 'thin', color: { argb: 'CBD5E1' } }
  };

  headerRow.eachCell((cell) => {
    cell.border = thinBorder;
  });

  extractions.forEach((ext, index) => {
    const customers = (ext.customers || [(ext as any).customer]).filter(Boolean);
    const payments = ext.payments || [];
    const totalValue = ext.valorTotalProposta || payments.reduce((acc, p) => acc + (p.valorTotal || 0), 0);
    const pDate = getProposalDate(ext);
    const salesTeam = (ext as any).salesTeam || ext.sales_team || {};

    const row = sheet.addRow({
      data: pDate && !isNaN(pDate.getTime()) ? pDate.toLocaleDateString('pt-BR') : '-',
      empreendimento: ext.property?.empreendimento || '-',
      torre: ext.property?.torre || '-',
      unidade: ext.property?.unidade || '-',
      corretor1: salesTeam.corretor1 || '-',
      corretor2: salesTeam.corretor2 || '-',
      comprador: customers[0]?.nome || '-',
      cpf: customers[0]?.cpf || '-',
      telefone: customers[0]?.telefone || '-',
      email: customers[0]?.email || '-',
      cidade: ext.address?.cidade || '-',
      estado: ext.address?.estado || '-',
      valorTotal: totalValue,
      propostaStatus: ext.proposta_status || 'AGUARDANDO APROVAÇÃO',
      cvcStatus: ext.cvc_status || 'PENDENTE',
      corretagemStatus: ext.corretagem_status || 'PENDENTE',
      formaPagamento: ext.forma_pagamento_comissao || 'PAGADORIA',
      status: ext.status || '-',
      infoAdicionais: ext.informacoes_adicionais || '-'
    });

    row.height = 20;
    const isEven = index % 2 === 0;
    const fillColor = isEven ? 'FFFFFF' : 'F8FAFC';

    row.eachCell((cell, colNumber) => {
      cell.font = { name: 'Arial', size: 9, color: { argb: '334155' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillColor } };
      cell.border = thinBorder;
      
      if (colNumber === 1 || colNumber === 3 || colNumber === 4 || colNumber === 8 || colNumber === 12 || colNumber === 14 || colNumber === 15 || colNumber === 16 || colNumber === 18) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else if (colNumber === 13) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
        cell.numFmt = '"R$ "#,##0.00';
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }
    });
  });

  const totalRowIndex = extractions.length + 2;
  const totalRow = sheet.insertRow(totalRowIndex, {
    data: 'TOTAIS',
    empreendimento: `${extractions.length} proposta(s)`,
    valorTotal: { formula: `SUM(M2:M${totalRowIndex - 1})` }
  });

  totalRow.height = 24;
  totalRow.eachCell((cell, colNumber) => {
    cell.font = { name: 'Arial', size: 9, bold: true, color: { argb: '0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'E2E8F0' } };
    cell.border = {
      top: { style: 'medium', color: { argb: '0F172A' } },
      bottom: { style: 'medium', color: { argb: '0F172A' } },
      left: { style: 'thin', color: { argb: 'CBD5E1' } },
      right: { style: 'thin', color: { argb: 'CBD5E1' } }
    };
    if (colNumber === 13) {
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
      cell.numFmt = '"R$ "#,##0.00';
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    }
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const dateStr = new Date().toISOString().slice(0, 10);
  a.download = `Dashboard_Propostas_${dateStr}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => window.URL.revokeObjectURL(url), 2000);
}
