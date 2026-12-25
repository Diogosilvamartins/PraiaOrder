'use server'
import { placeOrder } from '@/features/customer/session'

// O Next confere a origem de toda server action; a sessão do cliente vem do cookie.
export const send = async (input: unknown) => placeOrder(input)
