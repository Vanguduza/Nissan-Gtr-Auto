import { notFound } from "next/navigation";
import { StaffOverviewDashboard, type OverviewDetail } from "@/components/staff-overview-dashboard";
const reports = ["payment-mix", "top-products", "customer-segments", "recent-orders", "inventory"] as const;
export default async function OverviewReportPage({ params, searchParams }: {
  params: Promise<{ report: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { report } = await params;
  if (!reports.includes(report as OverviewDetail)) notFound();
  const { from, to } = await searchParams;
  const validDate = (value?: string) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  return <StaffOverviewDashboard detail={report as OverviewDetail} initialFrom={validDate(from)} initialTo={validDate(to)} />;
}
