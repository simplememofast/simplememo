-- Availability check for the declared window only. No event or install IDs.
-- Truncated storage cannot tell us how many attempts actually took place.
WITH scope AS (
  SELECT '5.8.46' AS version, '1179' AS build,
    '2026-09-08T17:13:59Z' AS start_utc, '2026-10-06T17:13:59Z' AS end_utc
)
SELECT version, build, start_utc, end_utc,
  (SELECT date(MIN(server_timestamp) / 1000, 'unixepoch') FROM app_analytics_events) AS earliest_retained_day,
  (SELECT COUNT(*) FROM app_analytics_events
    WHERE app_version = scope.version AND build_number = scope.build
      AND server_timestamp >= unixepoch(scope.start_utc) * 1000
      AND server_timestamp < unixepoch(scope.end_utc) * 1000
      AND event_name IN ('obsidian_append_success', 'obsidian_append_failed', 'obsidian_destination_changed')
  ) AS retained_events
FROM scope;
