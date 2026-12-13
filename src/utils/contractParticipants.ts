export interface CredencialParticipante {
  nome: string;
  apelido: string;
  cpf: string;
  creci: string;
  cargo: string;
  email: string;
  telefone: string;
}

export function normalizeParticipantText(value?: string): string {
  if (!value) return '';
  return String(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function isImobiliariaParticipantRole(value?: string): boolean {
  const norm = normalizeParticipantText(value);
  if (!norm) return false;
  return norm.includes('imobiliaria');
}

export function resolveAuthoritativeParties(params: {
  data?: any;
  liveCommissionedParties?: any[];
  activeResultId?: string;
  waterfall?: any;
  overrideParties?: any[];
}): any[] {
  const { data, liveCommissionedParties, activeResultId, waterfall, overrideParties } = params;
  const isCurrentProposal = !data || !data.id || (activeResultId ? data.id === activeResultId : false);

  if (overrideParties && overrideParties.length > 0) {
    return overrideParties;
  }
  if (isCurrentProposal && liveCommissionedParties && liveCommissionedParties.length > 0) {
    return liveCommissionedParties;
  }
  if (data?.commissionedParties && data.commissionedParties.length > 0) {
    return data.commissionedParties;
  }
  if (data?.commissioned_parties && data.commissioned_parties.length > 0) {
    return data.commissioned_parties;
  }
  if (waterfall?.participantes && waterfall.participantes.length > 0) {
    return waterfall.participantes;
  }
  if (data?.manual_waterfall?.participantes && data.manual_waterfall.participantes.length > 0) {
    return data.manual_waterfall.participantes;
  }
  if (liveCommissionedParties && liveCommissionedParties.length > 0) {
    return liveCommissionedParties;
  }
  return [];
}

export function createHiddenPartyChecker(authoritativeParties: any[]) {
  const hiddenRolesSet = new Set<string>();
  const visibleRolesSet = new Set<string>();
  const hiddenRoleAndNameSet = new Set<string>();

  (authoritativeParties || []).forEach((p: any) => {
    const rNorm = normalizeParticipantText(p?.role);
    if (!rNorm) return;
    if (p?.hideAndSum) {
      hiddenRolesSet.add(rNorm);
      if (p.name) {
        String(p.name).split(',').forEach((n: string) => {
          const nNorm = normalizeParticipantText(n);
          if (nNorm) hiddenRoleAndNameSet.add(`${rNorm}:::${nNorm}`);
        });
      }
    } else {
      visibleRolesSet.add(rNorm);
    }
  });

  return (role?: string, name?: string, partyObj?: any): boolean => {
    if (partyObj && typeof partyObj.hideAndSum === 'boolean') {
      return partyObj.hideAndSum;
    }
    if (role && isImobiliariaParticipantRole(role)) return false;
    if (name && isImobiliariaParticipantRole(name)) return false;

    const roleNorm = normalizeParticipantText(role);
    const nameNorm = normalizeParticipantText(name);

    if (roleNorm && nameNorm && hiddenRoleAndNameSet.has(`${roleNorm}:::${nameNorm}`)) {
      return true;
    }

    if (roleNorm && !visibleRolesSet.has(roleNorm)) {
      if (hiddenRolesSet.has(roleNorm)) return true;
      for (const hr of hiddenRolesSet) {
        if (hr === roleNorm) return true;
        const numRole = roleNorm.match(/\b([0-9]+)\b/)?.[1];
        const numHr = hr.match(/\b([0-9]+)\b/)?.[1];
        if (numRole && numHr && numRole !== numHr) {
          continue;
        }
        if (roleNorm.includes(hr) || hr.includes(roleNorm)) {
          return true;
        }
      }
    }
    return false;
  };
}

export function resolveCredenciaisParticipantes(params: {
  data?: any;
  cargosList?: any[];
  liveCommissionedParties?: any[];
  activeResultId?: string;
  waterfall?: any;
  effectiveSigners?: any[];
  overrideParties?: any[];
}): {
  authoritativeParties: any[];
  isPartyHidden: (role?: string, name?: string, partyObj?: any) => boolean;
  participants: CredencialParticipante[];
} {
  const {
    data,
    cargosList = [],
    liveCommissionedParties,
    activeResultId,
    waterfall,
    effectiveSigners = [],
    overrideParties
  } = params;

  const authoritativeParties = resolveAuthoritativeParties({
    data,
    liveCommissionedParties,
    activeResultId,
    waterfall,
    overrideParties
  });

  const isPartyHidden = createHiddenPartyChecker(authoritativeParties);
  const participants: CredencialParticipante[] = [];

  const activeParties = (authoritativeParties || []).filter((p: any) => {
    if (!p) return false;
    if (p.hideAndSum) return false;
    if (isPartyHidden(p.role, p.name, p)) return false;
    const rNorm = normalizeParticipantText(p.role);
    if (rNorm === 'imobiliaria' || isImobiliariaParticipantRole(p.role)) return false;
    if (isImobiliariaParticipantRole(p.name) || String(p.name || '').toLowerCase().includes('rodolfo jerry')) return false;
    return Boolean(p.name && String(p.name).trim() !== '' && !String(p.name).includes('___'));
  });

  activeParties.forEach((p: any) => {
    const names = String(p.name).split(',');
    names.forEach((n: string) => {
      const nameTrimmed = n.trim();
      if (!nameTrimmed || nameTrimmed.includes('___')) return;
      if (isPartyHidden(p.role, nameTrimmed, p)) return;
      if (isImobiliariaParticipantRole(nameTrimmed) || nameTrimmed.toLowerCase().includes('rodolfo jerry')) return;

      const nameNorm = normalizeParticipantText(nameTrimmed);

      const match =
        cargosList.find((c: any) =>
          (c?.nome && normalizeParticipantText(c.nome) === nameNorm) ||
          (c?.apelido && normalizeParticipantText(c.apelido) === nameNorm)
        ) ||
        cargosList.find((c: any) =>
          c?.nome && normalizeParticipantText(c.nome).startsWith(nameNorm)
        );

      const resolvedNome = match?.nome ? String(match.nome).trim() : nameTrimmed;
      const resolvedNomeNorm = normalizeParticipantText(resolvedNome);
      const roleTrimmed = p.role ? String(p.role).trim() : '';

      const existing = participants.find(ap => {
        const apNorm = normalizeParticipantText(ap.nome);
        return apNorm === resolvedNomeNorm || apNorm === nameNorm;
      });

      if (existing) {
        const currentRoles = existing.cargo.split(',').map(r => normalizeParticipantText(r));
        if (roleTrimmed && !currentRoles.includes(normalizeParticipantText(roleTrimmed))) {
          existing.cargo = `${existing.cargo}, ${roleTrimmed}`;
        }
        return;
      }

      participants.push({
        nome: resolvedNome,
        apelido: (match?.apelido && String(match.apelido).trim()) || nameTrimmed.split(' ')[0],
        cpf: (match?.cpf_cnpj && String(match.cpf_cnpj).trim()) || '-',
        creci: (match?.creci && String(match.creci).trim()) || '-',
        cargo: roleTrimmed || (match?.cargo && String(match.cargo).trim()) || 'Corretor',
        email: (match?.email && String(match.email).trim()) || '',
        telefone: (match?.telefone && String(match.telefone).trim()) || ''
      });
    });
  });

  if (effectiveSigners && effectiveSigners.length > 0) {
    effectiveSigners.forEach((sig: any) => {
      if (!sig?.name || String(sig.name).includes('___')) return;
      const sigNorm = normalizeParticipantText(sig.name);
      const match = participants.find(ap =>
        normalizeParticipantText(ap.nome) === sigNorm ||
        normalizeParticipantText(ap.apelido) === sigNorm
      );
      if (match) {
        if (sig.cpf && String(sig.cpf).trim() && (match.cpf === '-' || !match.cpf)) {
          match.cpf = String(sig.cpf).trim();
        }
        if (sig.creci && String(sig.creci).trim() && (match.creci === '-' || !match.creci)) {
          match.creci = String(sig.creci).trim();
        }
        if (sig.email && String(sig.email).trim() && !match.email) {
          match.email = String(sig.email).trim();
        }
        if (sig.phone && String(sig.phone).trim() && !match.telefone) {
          match.telefone = String(sig.phone).trim();
        }
      }
    });
  }

  return {
    authoritativeParties,
    isPartyHidden,
    participants
  };
}
