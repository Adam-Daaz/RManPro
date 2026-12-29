-- Store only the SHA-256 hash of the verification token. Pending 64-char hex
-- tokens issued before this migration are replaced by their hash in place:
-- the plain token in the mail link still matches after this change.
UPDATE staff
   SET email_verification_token = encode(sha256(convert_to(email_verification_token, 'UTF8')), 'hex')
 WHERE email_verification_token IS NOT NULL
   AND length(email_verification_token) = 64
   AND email_verification_token ~ '^[0-9a-f]{64}$';
