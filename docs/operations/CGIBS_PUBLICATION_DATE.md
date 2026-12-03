# CGIBS publication date reconciliation

The portal lists the act date in the heading and the publication date in a
separate marker. Publication may occur after the act date. A marker earlier
than the dated heading of the same formal act does not provide a publication
date. The parser does not substitute the heading or upload date for the marker.

For exact CGIBS artifact origins, the same strong act with a different date is
recorded as a version observation, with `cgibsObservedPublishedOn` in source
metadata. The publication ID, canonical date and identity columns are retained.
Distinct acts and origins still use the normal conflict checks.

## Read-only scan

Run with an approved read-only connection. Earlier dates are priority
candidates; later dates are differences to corroborate against the portal,
which may legitimately publish an act later than its heading date.

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
WITH cgibs AS (
  SELECT DISTINCT p.id, p.title, p.published_on
  FROM publications p
  JOIN publication_origins o ON o.publication_id = p.id
  JOIN sources s ON s.id = o.source_id
  WHERE s.connector_key = 'cgibs'
), heading AS (
  SELECT id, title, published_on,
         regexp_match(upper(title),
           '^.{0,140}?[[:space:],]DE[[:space:]]+([0-9]{1,2})[[:space:]]+DE[[:space:]]+([[:alpha:]]+)[[:space:]]+DE[[:space:]]+([0-9]{4})') AS parts
  FROM cgibs
), decoded AS (
  SELECT *, array_position(ARRAY['JANEIRO','FEVEREIRO','MARÇO','ABRIL','MAIO','JUNHO',
    'JULHO','AGOSTO','SETEMBRO','OUTUBRO','NOVEMBRO','DEZEMBRO'], parts[2]) AS month
  FROM heading
  WHERE parts IS NOT NULL
), dates AS (
  SELECT id, title, published_on,
    CASE WHEN month IS NOT NULL AND parts[3]::int BETWEEN 1900 AND 2100
      AND parts[1]::int BETWEEN 1 AND 31
      THEN make_date(parts[3]::int, month, 1) + (parts[1]::int - 1)
    END AS heading_date,
    month
  FROM decoded
)
SELECT id, title, published_on, heading_date,
       CASE WHEN published_on < heading_date THEN 'BEFORE_HEADING'
            WHEN published_on IS NULL THEN 'MISSING'
            ELSE 'AFTER_HEADING' END AS classification
FROM dates
WHERE extract(month FROM heading_date) = month
  AND published_on IS DISTINCT FROM heading_date
ORDER BY (published_on < heading_date) DESC NULLS LAST, heading_date, id;
ROLLBACK;
```

## Historical correction proposal

For a confirmed row, obtain a mandate covering its UUID, expected old date and
identity and the verified new publication date. Prefer a transactionally
guarded correction of the date and corresponding strong basis/hash, preserving
the publication UUID, origins, versions and references. Before any write,
compute the new identity with the application normalizer and check collisions
and downstream identity consumers. If the target identity already exists on
another row, stop for a separate reconciliation decision. Rehearse and review
the exact operation before production. The version observation alone does not
change the canonical display date.
