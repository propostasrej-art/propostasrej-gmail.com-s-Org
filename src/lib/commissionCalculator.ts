import { PaymentInstallment, RegraComissao, InstallmentTypeConfig } from "../types";

export interface CondicaoPagamentoItem {
  quantidade: number;
  tipo: string;
  valorUnitario: number;
  vencimento: string;
  vencimentoFinal: string;
  valorTotal: number;
}

export interface CommissionResult {
  comissaoTotal: number;
  fluxo: Array<PaymentInstallment & { tipo_fluxo: 'PROTEGIDA' | 'ELEGÍVEL', valorLiquido: number }>;
  fluxoConsolidado: Array<PaymentInstallment & { tipo_fluxo: 'PROTEGIDA' | 'ELEGÍVEL', valorLiquido: number }>;
  saldoComissaoRestante: number;
  isViavel: boolean;
  condicaoPreco: CondicaoPagamentoItem[];
  condicaoComissao: CondicaoPagamentoItem[];
}

/**
 * Verifica se uma parcela deve ser excluída da base de cálculo das comissões.
 * Conforme regra de negócio estrita: parcelas do tipo "Bônus Repasse", "Bonus Repasse",
 * qualquer tipo de "Bônus", "Bonificação", "Bônus Adimplimento" e "Inadimplemento"
 * NÃO integram a base de cálculo de honorários/comissões imobiliárias.
 */
export function isExcludedFromCommissionBase(tipo?: string): boolean {
  if (!tipo || typeof tipo !== 'string') return false;
  const norm = tipo
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  // 1. Qualquer parcela contendo "bonus" ou "bonific" (ex: "Bônus Repasse", "Bonus Repasse", "Parcela Bônus Repasse",
  // "Bônus", "Bonus", "Repasse de Bônus", "Bônus de Repasse", "Bônus Construtora", "Bônus Entrada", etc.)
  if (norm.includes('bonus') || norm.includes('bonific')) return true;

  // 2. Variações expressas com "repasse" associadas a benefício, desconto, abatimento ou subsídio
  if (norm.includes('repasse') && (norm.includes('desconto') || norm.includes('abatimento') || norm.includes('subsidio'))) return true;

  // 3. Bônus Adimplimento / Adimplência / Inadimplemento
  if (norm.includes('adimpl') || norm.includes('inadimpl')) return true;

  return false;
}

/**
 * Verifica se uma parcela é expressamente do tipo "Incorporador Mensal" / "Mensal Incorporador",
 * da qual NÃO deve ser deduzida comissão de corretagem.
 * A parcela "Mensal" comum TEM dedução de comissão normalmente.
 */
export function isParcelaIncorporadorMensal(tipo?: string): boolean {
  if (!tipo || typeof tipo !== 'string') return false;
  const norm = tipo
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  // Apenas parcelas expressamente vinculadas a "incorporador" / "incorporadora" E "mensal"
  // (ex: "incorporador mensal", "mensal incorporador", "parcela incorporador mensal", "mensais incorporador")
  const hasIncorporador = norm.includes('incorporad') || norm.includes('construtor');
  const hasMensal = norm.includes('mensal') || norm.includes('mensai') || norm.includes('mes');

  return hasIncorporador && hasMensal;
}

/**
 * Compara o tipo de uma parcela da proposta com o nome da parcela configurada na regra de comissão do empreendimento,
 * com suporte a normalização de acentos (NFD), maiúsculas/minúsculas e grupos de sinônimos
 * (Ato/Sinal/Entrada, Mensal/Mensais, Intermediária/Reforço/Anual/Semestral, Financiamento/Chaves/Saldo Final).
 */
export function matchRegraComissao(tipoParcela?: string, regraParcela?: string): boolean {
  if (!tipoParcela || !regraParcela) return false;

  const normalizeStr = (str: string) =>
    str
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

  const normTipo = normalizeStr(tipoParcela);
  const normRegra = normalizeStr(regraParcela);

  if (!normTipo || !normRegra) return false;

  // Matching exato ou inclusão de substring direta após remoção de acentos
  if (normTipo.includes(normRegra) || normRegra.includes(normTipo)) {
    return true;
  }

  // Grupos de Sinônimos Comuns no Mercado Imobiliário
  const isAtoGroup = (s: string) => s.includes('ato') || s.includes('sinal') || s.includes('entrada') || s.includes('inicial');
  const isMensalGroup = (s: string) => s.includes('mensal') || s.includes('mensai');
  const isIntermediariaGroup = (s: string) =>
    s.includes('intermediar') ||
    s.includes('reforco') ||
    s.includes('balao') ||
    s.includes('anual') ||
    s.includes('semestral') ||
    s.includes('trimestral');
  const isFinanciamentoGroup = (s: string) => s.includes('financ') || s.includes('chave') || s.includes('saldo');

  if (isAtoGroup(normTipo) && isAtoGroup(normRegra)) return true;
  if (isMensalGroup(normTipo) && isMensalGroup(normRegra)) return true;
  if (isIntermediariaGroup(normTipo) && isIntermediariaGroup(normRegra)) return true;
  if (isFinanciamentoGroup(normTipo) && isFinanciamentoGroup(normRegra)) return true;

  return false;
}

const PROTEGIDAS_BASE_KEYWORDS = [
  "financiamento",
  "fgts",
  "subsídio",
  "bancário",
  "instituição",
  "inadimplemento",
  "bonus",
  "bonific",
  "bonus repasse",
  "adimplimento",
  "incorporador mensal",
  "mensal incorporador"
];

/**
 * Resolve o limite de dedução de comissão para uma parcela individual, respeitando:
 * 1) Exclusão absoluta da base (ex: Bônus Repasse) -> 0
 * 2) Dedução explícita definida na linha da Proposta Comercial (deducao + tipoDeducao VALOR/PERCENTUAL)
 * 3) Regra personalizada configurada no empreendimento (regras_comissao)
 * 4) Parcelas protegidas padrão (Financiamento, FGTS, Incorporador Mensal, etc.) -> 0
 * 5) Fallback padrão: 100% elegível
 */
export function resolveInstallmentDeductionLimit(
  parcela: Pick<PaymentInstallment, 'tipo' | 'deducao' | 'tipoDeducao'>,
  valorOriginal: number,
  regras?: RegraComissao[]
): { hasOverride: boolean; limiteDeducao: number; tipoFluxo: 'PROTEGIDA' | 'ELEGÍVEL' } {
  const nomeClean = (parcela.tipo || "").toLowerCase();

  if (isExcludedFromCommissionBase(parcela.tipo)) {
    return { hasOverride: false, limiteDeducao: 0, tipoFluxo: 'PROTEGIDA' };
  }

  const hasExplicitType = parcela.tipoDeducao === 'VALOR' || parcela.tipoDeducao === 'PERCENTUAL';
  const rawDeducao = parcela.deducao;
  const hasNumericDeducao =
    rawDeducao !== undefined &&
    rawDeducao !== null &&
    String(rawDeducao).trim() !== '' &&
    !Number.isNaN(Number(rawDeducao));

  const hasExplicitDeducao =
    (hasExplicitType && hasNumericDeducao) ||
    (!parcela.tipoDeducao && hasNumericDeducao && Number(rawDeducao) > 0);

  if (hasExplicitDeducao) {
    const valNum = Math.max(0, Number(rawDeducao) || 0);
    const limiteBruto =
      parcela.tipoDeducao === 'PERCENTUAL'
        ? Number(((valorOriginal * valNum) / 100).toFixed(2))
        : Number(valNum.toFixed(2));
    const limiteCapped = Number(Math.min(valorOriginal, Math.max(0, limiteBruto)).toFixed(2));
    return {
      hasOverride: true,
      limiteDeducao: limiteCapped,
      tipoFluxo: limiteCapped > 0 ? 'ELEGÍVEL' : 'PROTEGIDA'
    };
  }

  const regraMatch = regras?.find(r => r.parcela && matchRegraComissao(parcela.tipo || nomeClean, r.parcela));
  if (regraMatch) {
    const valRegra = Math.max(0, Number(regraMatch.valor_deducao) || 0);
    const limiteBruto =
      regraMatch.tipo_deducao === 'PERCENTUAL'
        ? Number(((valorOriginal * valRegra) / 100).toFixed(2))
        : Number(valRegra.toFixed(2));
    const limiteCapped = Number(Math.min(valorOriginal, Math.max(0, limiteBruto)).toFixed(2));
    return {
      hasOverride: false,
      limiteDeducao: limiteCapped,
      tipoFluxo: limiteCapped > 0 ? 'ELEGÍVEL' : 'PROTEGIDA'
    };
  }

  if (
    PROTEGIDAS_BASE_KEYWORDS.some(ref => nomeClean.includes(ref)) ||
    isParcelaIncorporadorMensal(nomeClean)
  ) {
    return { hasOverride: false, limiteDeducao: 0, tipoFluxo: 'PROTEGIDA' };
  }

  return {
    hasOverride: false,
    limiteDeducao: Number(Math.max(0, valorOriginal).toFixed(2)),
    tipoFluxo: 'ELEGÍVEL'
  };
}

export function processarProposta(
  parcelas: PaymentInstallment[],
  percentualComissao: number,
  regras?: RegraComissao[],
  typeConfigs?: InstallmentTypeConfig[],
  formaPagamento?: string,
  valorTotalProposta?: number
): CommissionResult {
  const percentual = percentualComissao / 100;
  
  // 1. Cálculo da Comissão Total - Parcelas do tipo Bonus Repasse e Bônus Adimplimento/Inadimplemento não integram a base de cálculo
  const sumExcluded = parcelas
    .filter(p => isExcludedFromCommissionBase(p.tipo))
    .reduce((acc, p) => acc + (p.valorTotal || (p.quantidade ? p.quantidade * (p.valorUnitario || 0) : p.valorUnitario) || 0), 0);

  const sumAllParcelas = parcelas.reduce(
    (acc, p) => acc + (p.valorTotal || (p.quantidade ? p.quantidade * (p.valorUnitario || 0) : p.valorUnitario) || 0),
    0
  );

  // A base da comissão na Simulação de Fluxo Líquido deve corresponder exatamente ao resultado do valor calculado
  // das parcelas da proposta (ou valorTotalProposta se não houver parcelas cadastradas), subtraídas as exclusões.
  const baseCalculada = sumAllParcelas > 0 ? sumAllParcelas : (valorTotalProposta && valorTotalProposta > 0 ? valorTotalProposta : 0);
  const baseVendaTotal = Math.max(0, Number((baseCalculada - sumExcluded).toFixed(2)));

  const comissaoTotal = Number((baseVendaTotal * percentual).toFixed(2));
  
  // Se o pagamento for por NOTA (NF/REPASSE), não deduzimos as parcelas.
  // O valor líquido das parcelas será igual ao bruto.
  // Somente deduzimos se for "PAGADORIA" ou "PAGADORIA INCORPORADOR".
  const isNfRepasse = isNfRepasseFormaPagamento(formaPagamento);
  const deveDeduzir = !isNfRepasse;
  
  let saldoComissao = deveDeduzir ? comissaoTotal : 0;

  // 2. Data Parsing Utility
  const parseDate = (dateStr: string) => {
    if (!dateStr) return new Date(8640000000000000);
    const parts = dateStr.split(/[-/]/);
    if (parts.length === 3) {
      const p0 = parseInt(parts[0], 10);
      const p1 = parseInt(parts[1], 10);
      const p2 = parseInt(parts[2], 10);
      if (parts[0].length === 4) {
        // Formato YYYY-MM-DD
        return new Date(p0, p1 - 1, p2, 12, 0, 0);
      }
      // Formato DD/MM/YYYY
      return new Date(p2, p1 - 1, p0, 12, 0, 0);
    }
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) {
      // Definir meio-dia para datas genéricas também para evitar flutuação de timezone
      d.setHours(12, 0, 0, 0);
      return d;
    }
    return new Date(8640000000000000);
  };

  // 3. Achatar parcelas (Expandir quantidade > 1)
  const flattened: PaymentInstallment[] = [];
  parcelas.forEach(p => {
    const qty = p.quantidade || 1;
    const tipoLower = (p.tipo || "").toLowerCase();
    
    // Detectar periodicidade
    let monthsIncrease = 1;
    
    // 1. Verificar configurações dinâmicas
    const configMatch = typeConfigs?.find(cfg => 
      tipoLower.includes(cfg.descricao.toLowerCase())
    );

    if (configMatch) {
      monthsIncrease = configMatch.periodicidade;
    } else {
      // 2. Fallback para nomes padrões
      if (tipoLower.includes('anual')) monthsIncrease = 12;
      else if (tipoLower.includes('semestral')) monthsIncrease = 6;
      else if (tipoLower.includes('trimestral') || tipoLower.includes('trimetral')) monthsIncrease = 3;
    }

      const valorTotalLinha = p.valorTotal || (p.quantidade ? p.quantidade * (p.valorUnitario || 0) : p.valorUnitario) || 0;
      const valorUnitarioCalculado = qty > 0 ? Number((valorTotalLinha / qty).toFixed(2)) : 0;
      let somaUnidadesLinha = 0;

      for (let i = 0; i < qty; i++) {
        let vencimento = p.vencimento;
        
        // Incrementar mês se qty > 1
        if (i > 0 && p.vencimento) {
          const originalDate = parseDate(p.vencimento);
          if (!isNaN(originalDate.getTime()) && originalDate.getTime() < 8640000000000000) {
            const originalDay = originalDate.getDate();
            const startMonth = originalDate.getMonth();
            const startYear = originalDate.getFullYear();
            
            const totalMonths = startMonth + (i * monthsIncrease);
            const targetYear = startYear + Math.floor(totalMonths / 12);
            const targetMonth = totalMonths % 12;
            
            // Obter número máximo de dias no mês/ano de destino
            const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
            
            const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
            
            let targetDay = originalDay;
            if (targetMonth === 1) { // Fevereiro
              if (isLeapYear(targetYear)) {
                // Em ano bissexto, limitamos ao dia 29
                targetDay = Math.min(originalDay, 29);
              } else {
                // Em ano comum, limitamos ao dia 28
                targetDay = Math.min(originalDay, 28);
              }
            } else {
              // Em outros meses, manter o dia da parcela inicial (limitado apenas se o mês tiver menos dias, ex: dia 31 em abril limita a 30)
              targetDay = Math.min(originalDay, daysInTargetMonth);
            }
            
            const targetDate = new Date(targetYear, targetMonth, targetDay);
            const day = String(targetDate.getDate()).padStart(2, '0');
            const month = String(targetDate.getMonth() + 1).padStart(2, '0');
            const year = targetDate.getFullYear();
            vencimento = `${day}/${month}/${year}`;
          }
        }

        let valorItem = valorUnitarioCalculado;
        if (i === qty - 1) {
          valorItem = Number((valorTotalLinha - somaUnidadesLinha).toFixed(2));
        } else {
          somaUnidadesLinha = Number((somaUnidadesLinha + valorItem).toFixed(2));
        }

        flattened.push({
          ...p,
          quantidade: 1,
          vencimento,
          valorUnitario: valorItem,
          valorTotal: valorItem
        });
      }
    });

  // 4. Ordenação Cronológica
  const parcelasOrdenadas = flattened.sort((a, b) => 
    parseDate(a.vencimento).getTime() - parseDate(b.vencimento).getTime()
  );

  // 5. Simulação de Fluxo
  const fluxo = parcelasOrdenadas.map(p => {
    const valorOriginal = Number((p.valorTotal || 0).toFixed(2));
    const { limiteDeducao, tipoFluxo } = resolveInstallmentDeductionLimit(p, valorOriginal, regras);
    let valorLiquido = valorOriginal;

    if (tipoFluxo === 'ELEGÍVEL' && saldoComissao > 0 && limiteDeducao > 0) {
      const deducaoEfetiva = Number(Math.min(valorOriginal, limiteDeducao, saldoComissao).toFixed(2));
      valorLiquido = Number((valorOriginal - deducaoEfetiva).toFixed(2));
      saldoComissao = Number((saldoComissao - deducaoEfetiva).toFixed(2));
      if (saldoComissao < 0.005) saldoComissao = 0;
    }

    return {
      ...p,
      tipo_fluxo: tipoFluxo,
      valorLiquido
    };
  });

  // 6. Fluxo Consolidado (Agrupado por tipo original)
  const fluxoConsolidado = parcelas.map(p => {
    const nomeClean = (p.tipo || "").toLowerCase();
    const matches = fluxo.filter(f => f.tipo === p.tipo && f.valorUnitario === p.valorUnitario);
    
    // Sum components
    const totalBruto = matches.reduce((acc, f) => acc + f.valorTotal, 0);
    const totalLiquido = matches.reduce((acc, f) => acc + f.valorLiquido, 0);
    const tipoFluxo = matches.length > 0 ? matches[0].tipo_fluxo : 'ELEGÍVEL';

    return {
      ...p,
      tipo_fluxo: tipoFluxo as 'PROTEGIDA' | 'ELEGÍVEL',
      valorLiquido: totalLiquido
    };
  });

  const condicaoPreco = extrairCondicaoPagamentoDoFluxo(fluxo, 'preco');
  let condicaoComissao = extrairCondicaoPagamentoDoFluxo(fluxo, 'comissao');

  if (isNfRepasse && comissaoTotal > 0) {
    const parcelaFinan = fluxo.find(p =>
      ["financiamento", "fgts", "subsídio", "bancário", "instituição", "repasse"].some(ref =>
        (p.tipo || "").toLowerCase().includes(ref)
      )
    );
    const vencimentoNF = parcelaFinan?.vencimento || (fluxo.length > 0 ? fluxo[fluxo.length - 1].vencimento : 'A DEFINIR');
    condicaoComissao = [{
      quantidade: 1,
      tipo: 'NF/REPASSE (QUITAÇÃO ÚNICA)',
      valorUnitario: comissaoTotal,
      vencimento: vencimentoNF,
      vencimentoFinal: vencimentoNF,
      valorTotal: comissaoTotal
    }];
  }

  return {
    comissaoTotal,
    fluxo,
    fluxoConsolidado,
    saldoComissaoRestante: saldoComissao,
    isViavel: saldoComissao <= 0.01,
    condicaoPreco,
    condicaoComissao
  };
}

export function isNfRepasseFormaPagamento(
  formaPagamento?: string,
  detalhesParcelas?: Array<{ tipo?: string }>
): boolean {
  const fpUpper = (formaPagamento || '').trim().toUpperCase();
  if (fpUpper === 'NF/REPASSE' || fpUpper === 'NF_REPASSE' || fpUpper === 'NF / REPASSE') {
    return true;
  }
  if (
    !formaPagamento &&
    detalhesParcelas &&
    detalhesParcelas.length === 1 &&
    (detalhesParcelas[0]?.tipo || '').toUpperCase().includes('NF/REPASSE')
  ) {
    return true;
  }
  return false;
}

/**
 * Aplica a dedução de comissão do rateio salvo ao fluxo de parcelas da proposta.
 * O preço da parcela (valorLiquido) passa a ser estritamente:
 * Valor da Parcela da Proposta (Bruto) - Valor da Comissão Determinada no Rateio Salvo (valorRetido).
 * No modo NF/REPASSE, não há dedução nas parcelas do comprador (valorLiquido = valorTotal).
 */
export function aplicarDeducaoRateioAoFluxo(
  fluxo: Array<PaymentInstallment & { tipo_fluxo: 'PROTEGIDA' | 'ELEGÍVEL', valorLiquido: number }>,
  detalhesParcelas: Array<{ tipo?: string; valorParcela?: number; valorRetido: number; vencimento?: string }>,
  formaPagamento?: string
): Array<PaymentInstallment & { tipo_fluxo: 'PROTEGIDA' | 'ELEGÍVEL', valorLiquido: number }> {
  if (!fluxo || !detalhesParcelas || detalhesParcelas.length === 0) return fluxo;

  if (isNfRepasseFormaPagamento(formaPagamento, detalhesParcelas)) {
    return fluxo.map(f => ({
      ...f,
      valorLiquido: Number((f.valorTotal || 0).toFixed(2))
    }));
  }

  return fluxo.map((f, idx) => {
    const det = detalhesParcelas[idx];
    const valorBruto = (det && typeof det.valorParcela === 'number' && det.valorParcela > 0) ? det.valorParcela : f.valorTotal;
    const valorRetido = det ? (Number(det.valorRetido) || 0) : Math.max(0, valorBruto - f.valorLiquido);
    const valorLiquido = Number(Math.max(0, valorBruto - valorRetido).toFixed(2));
    return {
      ...f,
      vencimento: det?.vencimento || f.vencimento,
      valorTotal: valorBruto,
      valorLiquido
    };
  });
}

/**
 * Extrai a condição de pagamento das comissões levando em conta NF/REPASSE (1 parcela no rateio)
 * ou fluxo detalhado de dedução (PAGADORIA).
 */
export function extrairCondicaoComissaoAplicada(
  fluxo: Array<{
    tipo: string;
    vencimento: string;
    valorTotal: number;
    valorLiquido: number;
  }>,
  detalhesParcelas?: Array<{ tipo?: string; valorParcela?: number; valorRetido: number; vencimento?: string }>,
  formaPagamento?: string
): CondicaoPagamentoItem[] {
  if (isNfRepasseFormaPagamento(formaPagamento, detalhesParcelas) && detalhesParcelas && detalhesParcelas.length > 0) {
    return detalhesParcelas
      .filter(d => (Number(d.valorRetido) || 0) > 0.005)
      .slice(0, 1)
      .map(d => {
        const valor = Number((d.valorRetido || 0).toFixed(2));
        return {
          quantidade: 1,
          tipo: d.tipo || 'NF/REPASSE (QUITAÇÃO ÚNICA)',
          valorUnitario: valor,
          vencimento: d.vencimento || '',
          vencimentoFinal: d.vencimento || '',
          valorTotal: valor
        };
      });
  }
  return extrairCondicaoPagamentoDoFluxo(fluxo, 'comissao');
}

/**
 * Agrupa as parcelas do fluxo cronológico detalhado gerando a Condição de Pagamento
 * (seja do Preço/Líquido ou das Comissões) com prazos, quantidades e valores reais.
 */
export function extrairCondicaoPagamentoDoFluxo(
  fluxo: Array<{
    tipo: string;
    vencimento: string;
    valorTotal: number;
    valorLiquido: number;
  }>,
  campo: 'preco' | 'comissao'
): CondicaoPagamentoItem[] {
  if (!fluxo || fluxo.length === 0) return [];

  const parcelasValidas = fluxo
    .map(p => {
      const valor = campo === 'preco'
        ? Number((p.valorLiquido || 0).toFixed(2))
        : Number(Math.max(0, (p.valorTotal || 0) - (p.valorLiquido || 0)).toFixed(2));
      return {
        tipo: p.tipo,
        vencimento: p.vencimento || '',
        valor
      };
    })
    .filter(p => p.valor > 0.005);

  if (parcelasValidas.length === 0) return [];

  const grupos: CondicaoPagamentoItem[] = [];
  let grupoAtual: CondicaoPagamentoItem | null = null;

  for (const item of parcelasValidas) {
    if (
      grupoAtual &&
      grupoAtual.tipo.trim().toLowerCase() === item.tipo.trim().toLowerCase() &&
      Math.abs(grupoAtual.valorUnitario - item.valor) < 0.02
    ) {
      grupoAtual.quantidade += 1;
      grupoAtual.vencimentoFinal = item.vencimento;
      grupoAtual.valorTotal = Number((grupoAtual.valorTotal + item.valor).toFixed(2));
    } else {
      if (grupoAtual) {
        grupos.push(grupoAtual);
      }
      grupoAtual = {
        quantidade: 1,
        tipo: item.tipo,
        valorUnitario: item.valor,
        vencimento: item.vencimento,
        vencimentoFinal: item.vencimento,
        valorTotal: item.valor
      };
    }
  }

  if (grupoAtual) {
    grupos.push(grupoAtual);
  }

  return grupos;
}

/**
 * Deriva a Condição de Pagamento do Preço do Imóvel (valorTotal - valorRetido) e a Condição de Pagamento
 * das Comissões (valorRetido) diretamente da tabela de rateio salva (detalhesParcelas).
 */
export function extrairCondicoesPagamentoDoRateio(
  detalhesParcelas: Array<{
    tipo?: string;
    vencimento?: string;
    valorParcela?: number;
    valorRetido?: number;
  }>
): { condicaoPreco: CondicaoPagamentoItem[]; condicaoComissao: CondicaoPagamentoItem[] } {
  if (!detalhesParcelas || detalhesParcelas.length === 0) {
    return { condicaoPreco: [], condicaoComissao: [] };
  }

  const fluxoFake = detalhesParcelas.map(d => {
    const valorTotal = Number((d.valorParcela || 0).toFixed(2));
    const valorRetido = Number((d.valorRetido || 0).toFixed(2));
    const valorLiquido = Math.max(0, Number((valorTotal - valorRetido).toFixed(2)));
    return {
      tipo: d.tipo || 'Parcela',
      vencimento: d.vencimento || '',
      valorTotal,
      valorLiquido
    };
  });

  return {
    condicaoPreco: extrairCondicaoPagamentoDoFluxo(fluxoFake, 'preco'),
    condicaoComissao: extrairCondicaoPagamentoDoFluxo(fluxoFake, 'comissao')
  };
}

/**
 * Resolve a data de vencimento final de uma série de parcelas da proposta,
 * priorizando o fluxo expandido/ordenado da simulação e aplicando fallback cronológico exato.
 */
export function resolveVencimentoFinalSerie(
  parcela: {
    tipo?: string;
    quantidade?: number;
    valorUnitario?: number;
    valorTotal?: number;
    vencimento?: string;
    dataPrimeiroVencimento?: string;
    vencimentoFinal?: string;
  },
  seriesIndex: number,
  fluxo?: Array<any>,
  typeConfigs?: InstallmentTypeConfig[]
): string {
  const firstDue = parcela.dataPrimeiroVencimento || parcela.vencimento || '-';
  if (parcela.vencimentoFinal && parcela.vencimentoFinal.trim() && parcela.vencimentoFinal.trim() !== '-') {
    return parcela.vencimentoFinal.trim();
  }

  const qty = Number(parcela.quantidade || 1);
  if (qty <= 1) {
    return firstDue;
  }

  if (fluxo && fluxo.length > 0) {
    const hasSeriesIndex = fluxo.some(f => f && (f as any)._seriesIndex !== undefined);
    if (hasSeriesIndex) {
      const byIndex = fluxo.filter(f => (f as any)._seriesIndex === seriesIndex);
      if (byIndex.length > 0) {
        return byIndex[byIndex.length - 1].vencimento || firstDue;
      }
    }

    const tipoNorm = (parcela.tipo || '').trim().toLowerCase();
    const unitExpected =
      Number(parcela.valorUnitario || 0) ||
      (qty > 0 ? Number(parcela.valorTotal || 0) / qty : 0);
    const byMatch = fluxo.filter(f => {
      const fTipo = (f?.tipo || '').trim().toLowerCase();
      const fUnit = Number(f?.valorUnitario || f?.valorTotal || 0);
      return fTipo === tipoNorm && Math.abs(fUnit - unitExpected) < 0.05;
    });
    if (byMatch.length > 0) {
      return byMatch[byMatch.length - 1].vencimento || firstDue;
    }
  }

  if (!firstDue || firstDue === '-') {
    return '-';
  }

  const parts = firstDue.split(/[-/]/);
  let startDate: Date | null = null;
  if (parts.length === 3) {
    const p0 = parseInt(parts[0], 10);
    const p1 = parseInt(parts[1], 10);
    const p2 = parseInt(parts[2], 10);
    if (!isNaN(p0) && !isNaN(p1) && !isNaN(p2)) {
      startDate = parts[0].length === 4
        ? new Date(p0, p1 - 1, p2, 12, 0, 0)
        : new Date(p2, p1 - 1, p0, 12, 0, 0);
    }
  }
  if (!startDate || isNaN(startDate.getTime())) {
    return firstDue;
  }

  const tipoLower = (parcela.tipo || '').toLowerCase();
  let monthsIncrease = 1;
  const configMatch = typeConfigs?.find(cfg =>
    tipoLower.includes((cfg.descricao || '').toLowerCase())
  );
  if (configMatch) {
    monthsIncrease = configMatch.periodicidade || 1;
  } else if (tipoLower.includes('anual')) {
    monthsIncrease = 12;
  } else if (tipoLower.includes('semestral')) {
    monthsIncrease = 6;
  } else if (tipoLower.includes('trimestral') || tipoLower.includes('trimetral')) {
    monthsIncrease = 3;
  }

  const originalDay = startDate.getDate();
  const startMonth = startDate.getMonth();
  const startYear = startDate.getFullYear();
  const totalMonths = startMonth + (qty - 1) * monthsIncrease;
  const targetYear = startYear + Math.floor(totalMonths / 12);
  const targetMonth = totalMonths % 12;
  const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);

  let targetDay = originalDay;
  if (targetMonth === 1) {
    targetDay = isLeapYear(targetYear) ? Math.min(originalDay, 29) : Math.min(originalDay, 28);
  } else {
    targetDay = Math.min(originalDay, daysInTargetMonth);
  }

  const targetDate = new Date(targetYear, targetMonth, targetDay, 12, 0, 0);
  const day = String(targetDate.getDate()).padStart(2, '0');
  const month = String(targetDate.getMonth() + 1).padStart(2, '0');
  const year = targetDate.getFullYear();
  return `${day}/${month}/${year}`;
}
