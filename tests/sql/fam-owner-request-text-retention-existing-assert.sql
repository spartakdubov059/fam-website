select count(*) = 1 as historical_source_text_scrubbed
from private.fam_owner_requests
where id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001'
  and request_text is null
  and pg_catalog.octet_length(request_text_sha256) = 32;
\if :historical_source_text_scrubbed
\else
  \echo 'retention migration did not clear completed historical owner request text'
  \quit 1
\endif
