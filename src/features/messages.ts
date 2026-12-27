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
