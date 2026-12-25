-- Somente para o ambiente local. Em produção as senhas são definidas à mão, fora do repositório.
alter role app_server password 'app_server_local';
alter role auth_server password 'auth_server_local';
