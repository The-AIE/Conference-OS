-- Read-only preflight for #867. Compare options for existing sponsorships
-- without an assignment. Count HELD inventory because holds can expire.
-- "lostAll" counts sponsorships that would lose every formerly eligible option.
WITH prior AS (
  SELECT es.id, es."eventId", es."tierId", t.name,
         ((t."eventId" IS NULL OR t."eventId" = es."eventId") AND (
           t."boothIncluded" OR es."tierId" = ANY (b."tierIds")
           OR EXISTS (
             SELECT 1
             FROM "EventSponsorAddOn" p
             JOIN "SponsorAddOn" a ON a.id = p."addOnId" AND a."eventId" = es."eventId"
             WHERE p."eventSponsorId" = es.id
               AND jsonb_typeof(es."customBenefits"->'boothPurchaseIds') = 'array'
               AND (es."customBenefits"->'boothPurchaseIds') ? p.id
               AND NOT jsonb_path_exists(es."customBenefits"->'boothPurchaseIds',
                                         '$[*] ? (@.type() != "string" || @ == "")')
           )
         )) AS eligible
  FROM "EventSponsor" es
  JOIN "SponsorTier" t ON t.id = es."tierId"
  JOIN "BoothSpace" b ON b."eventId" = es."eventId"
  WHERE b.status IN ('AVAILABLE', 'HELD')
    AND (cardinality(t."boothSizeOptions") = 0 OR b."sizeLabel" = ANY (t."boothSizeOptions"))
    AND (cardinality(b."tierIds") = 0 OR es."tierId" = ANY (b."tierIds"))
    AND NOT EXISTS (
      SELECT 1 FROM "BoothSpace" owned
      WHERE owned."eventId" = es."eventId" AND owned."eventSponsorId" = es.id AND owned.status = 'ASSIGNED'
    )
), affected AS (
  SELECT "eventId", "tierId", name, id, NOT bool_or(eligible) AS lost_all
  FROM prior
  GROUP BY "eventId", "tierId", name, id
  HAVING NOT bool_and(eligible)
)
SELECT "eventId", "tierId", name, count(*)::int AS "lostAny",
       (count(*) FILTER (WHERE lost_all))::int AS "lostAll"
FROM affected
GROUP BY "eventId", "tierId", name
ORDER BY "eventId", "tierId";
