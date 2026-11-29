-- Vérification de l'adresse e-mail.
-- Par défaut TRUE : les comptes existants ne sont pas bloqués rétroactivement.
-- Les comptes créés par un administrateur (POST /api/users) sont insérés avec FALSE :
-- l'utilisateur doit confirmer son e-mail à sa première connexion (code à usage unique).
-- Le propriétaire se connecte déjà par licence + code OTP envoyé à son e-mail,
-- ce qui prouve le contrôle de l'adresse : il reste donc à TRUE.
alter table users add column if not exists email_verified boolean not null default true;
