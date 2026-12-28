export const MESSAGES: Record<string, string> = {
  ok: 'Salvo.',
  mp_ok: 'Mercado Pago conectado. Os clientes já podem pagar com Pix ou cartão pelo celular.',
  mp_failed: 'Não foi possível conectar ao Mercado Pago. Tente de novo.',
  pix_open: 'Há um pagamento online sem resultado final ou em acompanhamento. Enquanto isso, a conta do Mercado Pago não pode ser desconectada nem trocada.',
  duplicate: 'Já existe um cadastro com esse nome ou número.',
  in_use: 'Este insumo está em um prato. Tire do prato antes de excluir.',
  bad: 'Confira os campos. Preço como 12,50.',
  invalid: 'Confira os campos. Usuário: 3 a 30 letras sem acento, números, ponto, hífen ou sublinhado. Senha: 10 caracteres ou mais, sem o nome de usuário e fora das óbvias.',
  taken: 'Esse nome de usuário já está em uso. Escolha outro.',
  forbidden: 'Você não tem permissão para isso.',
  failed: 'Não foi possível concluir. Tente de novo.',
}

export const PROTECTION_LEVELS = { desligada: 'desligada', online: 'online', completa: 'completa' } as const
export type ProtectionLevel = keyof typeof PROTECTION_LEVELS

/** O que falta para subir o nível de proteção, pelo código que o banco devolve. */
export const LEVEL_CONDITIONS: Record<string, string> = {
  scheduler: 'O agendador não concluiu uma execução no prazo esperado.',
  legacy: 'Há cobrança antiga ainda sem parcela: espere o agendador adotá-la.',
  confirm_published: 'Falta confirmar que a versão publicada já tem a proteção.',
  confirm_inventory: 'Falta confirmar que o inventário de cobranças antigas foi conferido.',
  one_step: 'O nível sobe um de cada vez.',
  confirm_over_reserved: 'Falta confirmar que a lista de comandas com valor acima do total foi conferida.',
  bad: 'O pedido de mudança não é válido.',
}
