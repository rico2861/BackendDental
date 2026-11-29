-- Autorise le type de code 'verify' (vérification d'adresse e-mail à la première connexion).
alter table login_codes drop constraint if exists login_codes_kind_check;
alter table login_codes add constraint login_codes_kind_check check (kind in ('email','setup','owner','verify'));
