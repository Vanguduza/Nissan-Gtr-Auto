"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Database } from "@gtr/supabase-client";
import { useStaffAuth } from "@/components/staff-auth-context";
import { createWebClient } from "@/lib/supabase";

type ActivityRPC =
  Database["public"]["Functions"]["list_gtr_waha_catalogue_activity"];
type Coverage = Database["public"]["Functions"]["get_gtr_waha_catalogue_coverage"]["Returns"][number];
type Period = NonNullable<ActivityRPC["Args"]["p_days"]>;

export function WahaCatalogueActivity() {
  const userId = useStaffAuth()?.userId;
  const [period, setPeriod] = useState<Period>(30);
  const [rows, setRows] = useState<ActivityRPC["Returns"] | null>(null);
  const [failed, setFailed] = useState(false);
  const [coverage, setCoverage] = useState<Coverage>();

  useEffect(() => {
    const client = createWebClient();
    if (!client || !userId) return;
    const request = new AbortController();
    void (async () => {
      const args = { p_days: period };
      const [{ data, error }, summary] = await Promise.all([
        client.rpc("list_gtr_waha_catalogue_activity", args).abortSignal(request.signal),
        client.rpc("get_gtr_waha_catalogue_coverage", args).abortSignal(request.signal),
      ]);
      if (request.signal.aborted) return;
      setFailed(!!error);
      setRows(data ?? []);
      setCoverage(summary.error ? undefined : summary.data?.[0]);
    })();
    return () => request.abort();
  }, [period, userId]);

  if (!userId) return null;
  return (
    <>
      <label>
        Activity period{" "}
        <select
          value={period}
          onChange={(event) => {
            setRows(null);
            setCoverage(undefined);
            setFailed(false);
            setPeriod(Number(event.target.value) as Period);
          }}
        >
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </label>
      {coverage && (
        <dl aria-label="Catalogue coverage">
          <div><dt>Conversations with no public match</dt><dd>{coverage.no_match_conversations}</dd></div>
          <div><dt>Messages with no public match</dt><dd>{coverage.no_match_messages}</dd></div>
          <div><dt>Messages affected by lookup failures</dt><dd>{coverage.lookup_unavailable_messages}</dd></div>
        </dl>
      )}
      {failed
        ? <p role="alert">Product-match activity is unavailable.</p>
        : rows === null
        ? <p role="status">Loading product matches…</p>
        : rows.length === 0
        ? <p>No product matches in this period.</p>
        : (
          <table>
            <thead>
              <tr>
                <th scope="col">Product record</th>
                <th scope="col">Conversations</th>
                <th scope="col">Messages</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.product_id}>
                  <th scope="row">
                    {row.product_title
                      ? (
                        <Link
                          href={`/parts/${encodeURIComponent(row.product_id)}`}
                        >
                          {row.product_title}
                        </Link>
                      )
                      : "Product no longer listed"}
                  </th>
                  <td>{row.conversations}</td>
                  <td>{row.messages}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </>
  );
}
