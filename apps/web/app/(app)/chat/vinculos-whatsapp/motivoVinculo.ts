import { nomeDoContato } from '@delfrance/schemas';

/**
 * The title of a contact awaiting a cliente. WhatsApp profile names arrive empty
 * or as one character (`.`, an emoji), and an empty title was an empty, therefore
 * unclickable, link (Lucas, 2026-12-15): such a name shows the phone instead.
 */
export function nomeVinculo(row: { nome: string | null; telefone: string | null }): string {
  return nomeDoContato([row.nome], row.telefone) ?? 'Contato sem nome';
}

export function motivoVinculo(motivo: string): string {
  const labels: Record<string, string> = {
    sem_cliente: 'Nenhum cliente vinculado',
    sem_vinculo: 'Nenhum cliente vinculado',
    nenhum_cliente: 'Nenhum cliente vinculado',
    ambiguo: 'Mais de um cliente candidato',
    multiplos_clientes: 'Mais de um cliente candidato',
    conflito: 'Identificadores conflitantes',
    identificadores_conflitantes: 'Identificadores conflitantes',
    configuracao: 'Configuração incompleta',
  };
  return labels[motivo] ?? motivo;
}

export function estadoVinculo(estado: 'aguardando' | 'recuperando' | 'resolvido' | 'erro'): string {
  return {
    aguardando: 'Aguardando vínculo',
    recuperando: 'Recuperando mensagens',
    resolvido: 'Vinculado',
    erro: 'Erro na recuperação',
  }[estado];
}
