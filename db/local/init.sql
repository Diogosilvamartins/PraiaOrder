-- Só para o banco local. Imita o Neon: o dono do banco cria papéis, mas não é superusuário nem ignora RLS.
create role praia_owner login createrole nosuperuser nobypassrls password 'owner_local';
create database praia owner praia_owner;
