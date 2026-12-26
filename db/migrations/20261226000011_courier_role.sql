-- Sozinha no arquivo: o Postgres não deixa usar um valor novo de enum na mesma transação que o criou.
alter type public.member_role add value 'courier';
